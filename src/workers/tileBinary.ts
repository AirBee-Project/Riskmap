import type { RecordBatch, Table, Vector } from "apache-arrow";
import type { RGBAColor } from "../types/geometry/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import type { TileBinary, TileJobRequest } from "./kasaneWorkerProtocol";

/** 1ボクセル＝閉じたリング（最後の頂点は最初と同じ） */
const VERTS_PER_VOXEL = 5;

export type RawSpatialId = {
  z: number;
  f?: number | [number, number];
  x: number | [number, number];
  y: number | [number, number];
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

/** 座標の求め方は utils/parser/voxelToGeometry と同じ（Senri と共通の定義） */
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor">,
): TileBinary {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];

  let count = 0;
  for (const group of data) {
    count += group.spatialIds.length;
  }

  const vertexCount = count * VERTS_PER_VOXEL;
  // 全要素を必ず書くので、使い回しバッファの残留値は残らない
  const positions = new Float64Array(
    getBuffer(vertexCount * 3 * 8),
    0,
    vertexCount * 3,
  );
  const colors = new Uint8Array(getBuffer(vertexCount * 4), 0, vertexCount * 4);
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
  const fMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const fMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const xMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const xMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const yMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const yMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);

  const dictionaryColors = buildDictionaryColors(dictionary, req.heatmapDomain);
  // 頂点5個ぶんの色をまとめて書くための32bitビュー
  const colors32 = new Uint32Array(colors.buffer);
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
      const z = sid.z;
      const fLo = rangeMin(sid.f);
      const fHi = rangeMax(sid.f);
      const xLo = rangeMin(sid.x);
      const xHi = rangeMax(sid.x);
      const yLo = rangeMin(sid.y);
      const yHi = rangeMax(sid.y);

      const n = 2 ** z;
      const lonPerTile = 360 / n;
      const minLon = -180 + lonPerTile * xLo;
      const maxLon = -180 + lonPerTile * (xHi + 1);
      const maxLat =
        (Math.atan(Math.sinh(Math.PI - (yLo / n) * 2 * Math.PI)) * 180) /
        Math.PI;
      const minLat =
        (Math.atan(Math.sinh(Math.PI - ((yHi + 1) / n) * 2 * Math.PI)) * 180) /
        Math.PI;

      const resolution = 33554432 / n;
      const altitude = resolution * fLo;
      const elevation = resolution * (fHi - fLo + 1);

      // voxelToGeometry と同じ頂点順
      const p = i * VERTS_PER_VOXEL * 3;
      positions[p] = maxLon;
      positions[p + 1] = maxLat;
      positions[p + 2] = altitude;
      positions[p + 3] = minLon;
      positions[p + 4] = maxLat;
      positions[p + 5] = altitude;
      positions[p + 6] = minLon;
      positions[p + 7] = minLat;
      positions[p + 8] = altitude;
      positions[p + 9] = maxLon;
      positions[p + 10] = minLat;
      positions[p + 11] = altitude;
      positions[p + 12] = maxLon;
      positions[p + 13] = maxLat;
      positions[p + 14] = altitude;

      const v = i * VERTS_PER_VOXEL;
      elevations.fill(elevation, v, v + VERTS_PER_VOXEL);
      colors32.fill(packedColor, v, v + VERTS_PER_VOXEL);

      startIndices[i] = v;
      zs[i] = z;
      fMinArr[i] = fLo;
      fMaxArr[i] = fHi;
      xMinArr[i] = xLo;
      xMaxArr[i] = xHi;
      yMinArr[i] = yLo;
      yMaxArr[i] = yHi;
      valueRefs[i] = group.valueRef;
      i++;
    }
  }
  startIndices[count] = vertexCount;

  return {
    count,
    positions,
    colors,
    elevations,
    startIndices,
    zs,
    fMin: fMinArr,
    fMax: fMaxArr,
    xMin: xMinArr,
    xMax: xMaxArr,
    yMin: yMinArr,
    yMax: yMaxArr,
    valueRefs,
    dictionary,
    byteLength:
      positions.byteLength +
      colors.byteLength +
      elevations.byteLength +
      startIndices.byteLength +
      zs.byteLength +
      fMinArr.byteLength +
      fMaxArr.byteLength +
      xMinArr.byteLength +
      xMaxArr.byteLength +
      yMinArr.byteLength +
      yMaxArr.byteLength +
      valueRefs.byteLength,
  };
}

type RangeColumns = ReturnType<typeof readRangeColumns>;

function resolveRowRange(
  cols: RangeColumns,
  j: number,
): [number, number, number, number, number, number] {
  const fMin = cols.fMins[j];
  const fMax = cols.fMaxCol?.isValid(j) ? cols.fMaxs[j] : fMin;
  const xMin = cols.xMins[j];
  const xMax = cols.xMaxCol?.isValid(j) ? cols.xMaxs[j] : xMin;
  const yMin = cols.yMins[j];
  const yMax = cols.yMaxCol?.isValid(j) ? cols.yMaxs[j] : yMin;
  return [fMin, fMax, xMin, xMax, yMin, yMax];
}

function readRangeColumns(batch: RecordBatch) {
  const fMaxCol = batch.getChild("fMax");
  const xMaxCol = batch.getChild("xMax");
  const yMaxCol = batch.getChild("yMax");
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
  };
}

export function buildTileBinaryFromArrow(
  table: Table,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor">,
): TileBinary {
  const batches = table.batches.map(readRangeColumns);
  const count = table.numRows;

  const vertexCount = count * VERTS_PER_VOXEL;
  const positions = new Float64Array(
    getBuffer(vertexCount * 3 * 8),
    0,
    vertexCount * 3,
  );
  const colors = new Uint8Array(getBuffer(vertexCount * 4), 0, vertexCount * 4);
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
  const fMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const fMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const xMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const xMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const yMinArr = new Int32Array(getBuffer(count * 4), 0, count);
  const yMaxArr = new Int32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);

  const colors32 = new Uint32Array(colors.buffer);
  const colorScratch = new Uint8Array(4);
  const colorScratch32 = new Uint32Array(colorScratch.buffer);

  let i = 0;
  let dictionary: unknown[] = [];

  for (const [batchIndex, batch] of table.batches.entries()) {
    const cols = batches[batchIndex];

    const vColData = batch.getChild("value")?.data[0];
    const vRefCol = vColData?.dictionary as Vector | undefined;
    const vKeys = vColData?.values as Uint32Array | undefined;
    const vOffset = vColData?.offset ?? 0;

    if (vRefCol) {
      dictionary = Array.from(vRefCol.toArray());
    }
    const dictionaryColors = buildDictionaryColors(
      dictionary,
      req.heatmapDomain,
    );

    for (let j = 0; j < cols.numRows; j++) {
      const z = cols.zs[j];
      const [fLo, fHi, xLo, xHi, yLo, yHi] = resolveRowRange(cols, j);
      const vKey = vKeys ? vKeys[j + vOffset] : 0;

      const cellColor = dictionaryColors[vKey] ?? req.defaultColor;
      colorScratch[0] = cellColor.r;
      colorScratch[1] = cellColor.g;
      colorScratch[2] = cellColor.b;
      colorScratch[3] = cellColor.a;
      const packedColor = colorScratch32[0];

      const n = 2 ** z;
      const lonPerTile = 360 / n;
      const minLon = -180 + lonPerTile * xLo;
      const maxLon = -180 + lonPerTile * (xHi + 1);
      const maxLat =
        (Math.atan(Math.sinh(Math.PI - (yLo / n) * 2 * Math.PI)) * 180) /
        Math.PI;
      const minLat =
        (Math.atan(Math.sinh(Math.PI - ((yHi + 1) / n) * 2 * Math.PI)) * 180) /
        Math.PI;

      const resolution = 33554432 / n;
      const altitude = resolution * fLo;
      const elevation = resolution * (fHi - fLo + 1);

      const p = i * VERTS_PER_VOXEL * 3;
      positions[p] = maxLon;
      positions[p + 1] = maxLat;
      positions[p + 2] = altitude;
      positions[p + 3] = minLon;
      positions[p + 4] = maxLat;
      positions[p + 5] = altitude;
      positions[p + 6] = minLon;
      positions[p + 7] = minLat;
      positions[p + 8] = altitude;
      positions[p + 9] = maxLon;
      positions[p + 10] = minLat;
      positions[p + 11] = altitude;
      positions[p + 12] = maxLon;
      positions[p + 13] = maxLat;
      positions[p + 14] = altitude;

      const v = i * VERTS_PER_VOXEL;
      elevations.fill(elevation, v, v + VERTS_PER_VOXEL);
      colors32.fill(packedColor, v, v + VERTS_PER_VOXEL);

      startIndices[i] = v;
      zs[i] = z;
      fMinArr[i] = fLo;
      fMaxArr[i] = fHi;
      xMinArr[i] = xLo;
      xMaxArr[i] = xHi;
      yMinArr[i] = yLo;
      yMaxArr[i] = yHi;
      valueRefs[i] = vKey;
      i++;
    }
  }
  startIndices[count] = vertexCount;

  return {
    count,
    positions,
    colors,
    elevations,
    startIndices,
    zs,
    fMin: fMinArr,
    fMax: fMaxArr,
    xMin: xMinArr,
    xMax: xMaxArr,
    yMin: yMinArr,
    yMax: yMaxArr,
    valueRefs,
    dictionary,
    byteLength:
      positions.byteLength +
      colors.byteLength +
      elevations.byteLength +
      startIndices.byteLength +
      zs.byteLength +
      fMinArr.byteLength +
      fMaxArr.byteLength +
      xMinArr.byteLength +
      xMaxArr.byteLength +
      yMinArr.byteLength +
      yMaxArr.byteLength +
      valueRefs.byteLength,
  };
}
