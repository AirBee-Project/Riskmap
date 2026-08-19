import type { RecordBatch, Table, Vector } from "apache-arrow";
import type { RGBAColor } from "../types/geometry/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import type { TileBinary, TileJobRequest } from "./kasaneWorkerProtocol";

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
  const uniqueBuffers = new Set(buffers);
  for (const buf of uniqueBuffers) {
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
  colors: Uint8Array;
  colors32: Uint32Array;
  zs: Uint8Array;
  fMin: Int32Array;
  fMax: Int32Array;
  xMin: Uint32Array;
  xMax: Uint32Array;
  yMin: Uint32Array;
  yMax: Uint32Array;
  valueRefs: Uint32Array;
};

function allocateCellBuffers(count: number): CellBuffers {
  const colors = new Uint8Array(getBuffer(count * 4), 0, count * 4);
  const colors32 = new Uint32Array(colors.buffer);
  const zs = new Uint8Array(getBuffer(count), 0, count);
  const fMin = new Int32Array(getBuffer(count * 4), 0, count);
  const fMax = new Int32Array(getBuffer(count * 4), 0, count);
  const xMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const xMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);

  return {
    colors,
    colors32,
    zs,
    fMin,
    fMax,
    xMin,
    xMax,
    yMin,
    yMax,
    valueRefs,
  };
}

function calculateByteLength(buffers: CellBuffers): number {
  return (
    buffers.colors.byteLength +
    buffers.zs.byteLength +
    buffers.fMin.byteLength +
    buffers.fMax.byteLength +
    buffers.xMin.byteLength +
    buffers.xMax.byteLength +
    buffers.yMin.byteLength +
    buffers.yMax.byteLength +
    buffers.valueRefs.byteLength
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
) {
  buffers.colors32[i] = packedColor;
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

/** 座標の求め方は utils/parser/voxelToGeometry と同じ（Senri と共通の定義） */
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor">,
): TileBinary | null {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];

  let count = 0;
  for (const group of data) {
    count += group.spatialIds.length;
  }

  if (count === 0) return null;

  const buffers = allocateCellBuffers(count);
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
      );
      i++;
    }
  }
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
): TileBinary | null {
  const batches = table.batches.map(readRangeColumns);
  const count = table.numRows;

  if (count === 0) return null;

  const buffers = allocateCellBuffers(count);
  const colorScratch = new Uint8Array(4);
  const colorScratch32 = new Uint32Array(colorScratch.buffer);

  let i = 0;
  let dictionary: unknown[] = [];
  let dictionaryColors: (RGBAColor | undefined)[] = [];
  let dictionaryLoaded = false;

  for (const [batchIndex, batch] of table.batches.entries()) {
    const cols = batches[batchIndex];

    const valueVector = batch.getChild("value");
    const vRefCol = valueVector?.data[0]?.dictionary as Vector | undefined;
    const vKeys = valueVector?.toArray() as Uint32Array | undefined;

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
      );
      i++;
    }
  }
  const { colors32, ...restBuffers } = buffers;
  return {
    count,
    dictionary,
    byteLength: calculateByteLength(buffers),
    ...restBuffers,
  };
}
