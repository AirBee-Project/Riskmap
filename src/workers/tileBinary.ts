import type { RecordBatch, Table, Vector } from "apache-arrow";
import type { RGBAColor } from "../types/geometry/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import {
  EMPTY_TILE,
  TIME_LIMIT,
  type TileBinary,
  type TileJobRequest,
} from "./kasaneWorkerProtocol";

/** 1ボクセル＝閉じたリング（最後の頂点は最初と同じ） */
const VERTS_PER_VOXEL = 5;

export type RawSpatialId = {
  z: number;
  f?: number | [number, number];
  x: number | [number, number];
  y: number | [number, number];
  i?: number;
  t?: number | [number, number];
};

export type RawResponse = {
  dictionary?: unknown[];
  data?: { valueRef: number; spatialIds: RawSpatialId[] }[];
};

function rangeMin(val: number | [number, number] | undefined): number {
  if (val === undefined) return 0;
  return typeof val === "number" ? val : val[0];
}

function rangeMax(val: number | [number, number] | undefined): number {
  if (val === undefined) return 0;
  if (typeof val === "number") return val;
  return val.length > 1 ? val[1] : val[0];
}

function buildDictionaryColors(
  dictionary: unknown[],
  heatmapDomain: [number, number] | null,
): (RGBAColor | undefined)[] {
  if (!heatmapDomain) return dictionary.map(() => undefined);
  const scale = createHeatmapColorScale(heatmapDomain);
  return dictionary.map((val) => {
    const num = typeof val === "number" ? val : Number(val);
    return Number.isNaN(num) ? undefined : scale(num);
  });
}

const MAX_POOL_BYTES = 50 * 1024 * 1024; // 50MB per worker
const bufferPool = new Map<number, ArrayBuffer[]>();
let currentPoolBytes = 0;

function nextPowerOf2(n: number): number {
  let p = 8;
  while (p < n) p *= 2;
  return p;
}

export function releaseBuffers(buffers: ArrayBuffer[]) {
  for (const buf of buffers) {
    if (currentPoolBytes + buf.byteLength > MAX_POOL_BYTES) {
      // 上限を超える分はプールせず破棄（GCに任せる）
      continue;
    }

    currentPoolBytes += buf.byteLength;
    const bucketSize = nextPowerOf2(buf.byteLength);
    let bucket = bufferPool.get(bucketSize);
    if (!bucket) {
      bucket = [];
      bufferPool.set(bucketSize, bucket);
    }
    bucket.push(buf);
  }
}

function getBuffer(minByteLength: number): ArrayBuffer {
  const bucketSize = nextPowerOf2(minByteLength);
  const bucket = bufferPool.get(bucketSize);

  if (bucket && bucket.length > 0) {
    const buf = bucket.pop();
    if (buf) {
      currentPoolBytes -= buf.byteLength;
      return buf;
    }
  }

  return new ArrayBuffer(bucketSize);
}

export function clearBufferPool() {
  bufferPool.clear();
  currentPoolBytes = 0;
}

// -----------------------------------------------------------------------------
// バッファ管理・ジオメトリ生成の共通処理
// -----------------------------------------------------------------------------

type CellBuffers = {
  positions: Float64Array;
  colors: Uint8Array;
  colors32: Uint32Array;
  elevations: Float32Array;
  startIndices: Uint32Array;
  zs: Uint8Array;
  fMin: Int32Array;
  fMax: Int32Array;
  xMin: Uint32Array;
  xMax: Uint32Array;
  yMin: Uint32Array;
  yMax: Uint32Array;
  valueRefs: Uint32Array;
  timeSpans: Float32Array | null;
};

function allocateCellBuffers(count: number, temporal: boolean): CellBuffers {
  const vertexCount = count * VERTS_PER_VOXEL;
  const positions = new Float64Array(
    getBuffer(vertexCount * 3 * 8),
    0,
    vertexCount * 3,
  );
  const colors = new Uint8Array(getBuffer(vertexCount * 4), 0, vertexCount * 4);
  const colors32 = new Uint32Array(colors.buffer);
  const elevations = new Float32Array(
    getBuffer(vertexCount * 4),
    0,
    vertexCount,
  );
  const startIndices = new Uint32Array(
    getBuffer((count + 1) * 4),
    0,
    count + 1,
  );
  const zs = new Uint8Array(getBuffer(count), 0, count);
  const fMin = new Int32Array(getBuffer(count * 4), 0, count);
  const fMax = new Int32Array(getBuffer(count * 4), 0, count);
  const xMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const xMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);
  const timeSpans = temporal
    ? new Float32Array(getBuffer(vertexCount * 2 * 4), 0, vertexCount * 2)
    : null;

  return {
    positions,
    colors,
    colors32,
    elevations,
    startIndices,
    zs,
    fMin,
    fMax,
    xMin,
    xMax,
    yMin,
    yMax,
    valueRefs,
    timeSpans,
  };
}

function calculateByteLength(buffers: CellBuffers): number {
  return (
    buffers.positions.byteLength +
    buffers.colors.byteLength +
    buffers.elevations.byteLength +
    buffers.startIndices.byteLength +
    buffers.zs.byteLength +
    buffers.fMin.byteLength +
    buffers.fMax.byteLength +
    buffers.xMin.byteLength +
    buffers.xMax.byteLength +
    buffers.yMin.byteLength +
    buffers.yMax.byteLength +
    buffers.valueRefs.byteLength +
    (buffers.timeSpans?.byteLength ?? 0)
  );
}

function writeCellGeometry(
  buffers: CellBuffers,
  i: number,
  z: number,
  fLo: number,
  fHi: number,
  xLo: number,
  xHi: number,
  yLo: number,
  yHi: number,
  packedColor: number,
  valueRef: number,
  tStart: number,
  tEnd: number,
) {
  const n = 2 ** z;
  const lonPerTile = 360 / n;
  const minLon = -180 + lonPerTile * xLo;
  const maxLon = -180 + lonPerTile * (xHi + 1);
  const maxLat =
    (Math.atan(Math.sinh(Math.PI - (yLo / n) * 2 * Math.PI)) * 180) / Math.PI;
  const minLat =
    (Math.atan(Math.sinh(Math.PI - ((yHi + 1) / n) * 2 * Math.PI)) * 180) /
    Math.PI;

  const resolution = 33554432 / n;
  const altitude = resolution * fLo;
  const elevation = resolution * (fHi - fLo + 1);

  const p = i * VERTS_PER_VOXEL * 3;
  buffers.positions[p] = maxLon;
  buffers.positions[p + 1] = maxLat;
  buffers.positions[p + 2] = altitude;
  buffers.positions[p + 3] = minLon;
  buffers.positions[p + 4] = maxLat;
  buffers.positions[p + 5] = altitude;
  buffers.positions[p + 6] = minLon;
  buffers.positions[p + 7] = minLat;
  buffers.positions[p + 8] = altitude;
  buffers.positions[p + 9] = maxLon;
  buffers.positions[p + 10] = minLat;
  buffers.positions[p + 11] = altitude;
  buffers.positions[p + 12] = maxLon;
  buffers.positions[p + 13] = maxLat;
  buffers.positions[p + 14] = altitude;

  const v = i * VERTS_PER_VOXEL;
  buffers.elevations.fill(elevation, v, v + VERTS_PER_VOXEL);
  buffers.colors32.fill(packedColor, v, v + VERTS_PER_VOXEL);

  if (buffers.timeSpans) {
    for (let k = 0; k < VERTS_PER_VOXEL; k++) {
      const o = (v + k) * 2;
      buffers.timeSpans[o] = tStart;
      buffers.timeSpans[o + 1] = tEnd;
    }
  }

  buffers.startIndices[i] = v;
  buffers.zs[i] = z;
  buffers.fMin[i] = fLo;
  buffers.fMax[i] = fHi;
  buffers.xMin[i] = xLo;
  buffers.xMax[i] = xHi;
  buffers.yMin[i] = yLo;
  buffers.yMax[i] = yHi;
  buffers.valueRefs[i] = valueRef;
}

// -----------------------------------------------------------------------------
// JSON パース
// -----------------------------------------------------------------------------

/**
 * timeOrigin からの相対秒 [開始, 終了]。
 * 時間を持たないセル（静的テーブルを temporal グループに混ぜた場合）は常時表示にする。
 */
const ALWAYS_VISIBLE: [number, number] = [-TIME_LIMIT, TIME_LIMIT];

function jsonTimeSpan(
  origin: number | null,
  sid: RawSpatialId,
): [number, number] {
  if (origin === null) return [0, 0];
  if (sid.t === undefined) return ALWAYS_VISIBLE;
  const i = sid.i ?? 1;
  return [rangeMin(sid.t) * i - origin, (rangeMax(sid.t) + 1) * i - origin];
}

function arrowTimeSpan(
  origin: number | null,
  cols: RangeColumns,
  j: number,
): [number, number] {
  if (origin === null) return [0, 0];
  if (!cols.tMins || !cols.tMaxs || !cols.tMinCol?.isValid(j)) {
    return ALWAYS_VISIBLE;
  }
  // 要求は i=1 でも、サーバは同じ値が続く区間を i=60 などにまとめて返す
  const i = cols.is ? Number(cols.is[j]) || 1 : 1;
  return [
    Number(cols.tMins[j]) * i - origin,
    (Number(cols.tMaxs[j]) + 1) * i - origin,
  ];
}

/** 座標の求め方は utils/parser/voxelToGeometry と同じ（Senri と共通の定義） */
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "timeOrigin">,
): TileBinary {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];

  let count = 0;
  for (const group of data) {
    count += group.spatialIds.length;
  }

  if (count === 0) return EMPTY_TILE;

  const origin = req.timeOrigin;
  const buffers = allocateCellBuffers(count, origin !== null);
  const dictionaryColors = buildDictionaryColors(dictionary, req.heatmapDomain);

  const colorScratch = new Uint8Array(4);
  const colorScratch32 = new Uint32Array(colorScratch.buffer);

  let i = 0;
  for (const group of data) {
    const cellColor = dictionaryColors[group.valueRef] ?? req.defaultColor;
    colorScratch[0] = cellColor.r;
    colorScratch[1] = cellColor.g;
    colorScratch[2] = cellColor.b;
    colorScratch[3] = cellColor.a;
    const packedColor = colorScratch32[0];

    for (const sid of group.spatialIds) {
      const [tStart, tEnd] = jsonTimeSpan(origin, sid);
      writeCellGeometry(
        buffers,
        i,
        sid.z,
        rangeMin(sid.f),
        rangeMax(sid.f),
        rangeMin(sid.x),
        rangeMax(sid.x),
        rangeMin(sid.y),
        rangeMax(sid.y),
        packedColor,
        group.valueRef,
        tStart,
        tEnd,
      );
      i++;
    }
  }
  buffers.startIndices[count] = count * VERTS_PER_VOXEL;

  const { colors32, ...restBuffers } = buffers;
  return {
    count,
    dictionary,
    byteLength: calculateByteLength(buffers),
    ...restBuffers,
  };
}

// -----------------------------------------------------------------------------
// Arrow パース
// -----------------------------------------------------------------------------

type RangeColumns = ReturnType<typeof readRangeColumns>;

function resolveRowRange(
  cols: RangeColumns,
  j: number,
): [number, number, number, number, number, number] {
  const fMin = cols.fMins[j];
  const fMax =
    cols.fMaxCol && cols.fMaxs && cols.fMaxCol.isValid(j)
      ? cols.fMaxs[j]
      : fMin;
  const xMin = cols.xMins[j];
  const xMax =
    cols.xMaxCol && cols.xMaxs && cols.xMaxCol.isValid(j)
      ? cols.xMaxs[j]
      : xMin;
  const yMin = cols.yMins[j];
  const yMax =
    cols.yMaxCol && cols.yMaxs && cols.yMaxCol.isValid(j)
      ? cols.yMaxs[j]
      : yMin;
  return [fMin, fMax, xMin, xMax, yMin, yMax];
}

function readRangeColumns(batch: RecordBatch) {
  const fMaxCol = batch.getChild("fMax");
  const xMaxCol = batch.getChild("xMax");
  const yMaxCol = batch.getChild("yMax");
  const tMinCol = batch.getChild("tMin");
  return {
    numRows: batch.numRows,
    zs: batch.getChild("z")?.toArray() as Uint8Array,
    fMins: batch.getChild("fMin")?.toArray() as Int32Array,
    fMaxCol,
    fMaxs: fMaxCol?.toArray() as Int32Array,
    xMins: batch.getChild("xMin")?.toArray() as Uint32Array,
    xMaxCol,
    xMaxs: xMaxCol?.toArray() as Uint32Array,
    yMins: batch.getChild("yMin")?.toArray() as Uint32Array,
    yMaxCol,
    yMaxs: yMaxCol?.toArray() as Uint32Array,
    tMinCol,
    tMins: tMinCol?.toArray() as BigInt64Array | undefined,
    tMaxs: batch.getChild("tMax")?.toArray() as BigInt64Array | undefined,
    is: batch.getChild("i")?.toArray() as BigInt64Array | undefined,
  };
}

export function buildTileBinaryFromArrow(
  table: Table,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "timeOrigin">,
): TileBinary {
  const batches = table.batches.map(readRangeColumns);
  const count = table.numRows;

  if (count === 0) return EMPTY_TILE;

  const origin = req.timeOrigin;
  const buffers = allocateCellBuffers(count, origin !== null);
  const colorScratch = new Uint8Array(4);
  const colorScratch32 = new Uint32Array(colorScratch.buffer);

  let i = 0;
  let dictionary: unknown[] = [];
  let dictionaryColors: (RGBAColor | undefined)[] = [];
  let dictionaryLoaded = false;

  for (const [batchIndex, batch] of table.batches.entries()) {
    const cols = batches[batchIndex];

    const valueVector = batch.getChild("value");
    const valueData = valueVector?.data[0];
    const vRefCol = valueData?.dictionary as Vector | undefined;
    // 辞書型の toArray() は復号済みの値を返すので、添字は values から直接読む
    const vKeys = valueData?.values as Uint32Array | undefined;

    if (vRefCol) {
      dictionary = Array.from(vRefCol.toArray());
      dictionaryColors = buildDictionaryColors(dictionary, req.heatmapDomain);
      dictionaryLoaded = true;
    } else if (!dictionaryLoaded && dictionary.length === 0) {
      dictionaryColors = buildDictionaryColors(dictionary, req.heatmapDomain);
      dictionaryLoaded = true;
    }

    for (let j = 0; j < cols.numRows; j++) {
      const z = cols.zs[j];
      const [fLo, fHi, xLo, xHi, yLo, yHi] = resolveRowRange(cols, j);
      const vKey = vKeys ? vKeys[j] : 0;

      const [tStart, tEnd] = arrowTimeSpan(origin, cols, j);
      const cellColor = dictionaryColors[vKey] ?? req.defaultColor;
      colorScratch[0] = cellColor.r;
      colorScratch[1] = cellColor.g;
      colorScratch[2] = cellColor.b;
      colorScratch[3] = cellColor.a;
      const packedColor = colorScratch32[0];

      writeCellGeometry(
        buffers,
        i,
        z,
        fLo,
        fHi,
        xLo,
        xHi,
        yLo,
        yHi,
        packedColor,
        vKey,
        tStart,
        tEnd,
      );
      i++;
    }
  }
  buffers.startIndices[count] = count * VERTS_PER_VOXEL;

  const { colors32, ...restBuffers } = buffers;
  return {
    count,
    dictionary,
    byteLength: calculateByteLength(buffers),
    ...restBuffers,
  };
}
