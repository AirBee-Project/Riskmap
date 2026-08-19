import type { RecordBatch, Table, Vector } from "apache-arrow";
import type { RGBAColor } from "../types/geometry/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import type { TileBinary, TileJobRequest } from "./kasaneWorkerProtocol";

const LAT_METERS = 111320;

/** 最大値のセル */
const STACK_PEAK_ALPHA = 100;

/** z を y と衝突しない範囲までシフトして1つの数値キーに畳み込む（z は最大でも u8） */
const LAT_CACHE_Z_SHIFT = 2 ** 31;

/**
 * 柱1本ぶんの合成が単セルと同じ不透明度になるよう、1枚あたりを割り戻す。
 */
export function correctedAlpha(alpha: number, depth: number): number {
  if (depth <= 1) return alpha;
  if (alpha >= 255) return STACK_PEAK_ALPHA;
  return Math.round(255 * (1 - (1 - alpha / 255) ** (1 / depth)));
}

/** RGBA を Uint32 の1ワードへリトルエンディアンでパックする（colors32 にそのまま書ける形） */
function packRGBA32(r: number, g: number, b: number, a: number): number {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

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

const latCache = new Map<number, { maxLat: number; minLat: number }>();

/** 指定タイル行の緯度範囲をキャッシュ付きで求める */
function latRangeFor(
  z: number,
  y: number,
  n: number,
): { maxLat: number; minLat: number } {
  const cacheKey = z * LAT_CACHE_Z_SHIFT + y;
  let lats = latCache.get(cacheKey);
  if (!lats) {
    const maxLat =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
    const minLat =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
    lats = { maxLat, minLat };

    if (latCache.size >= 50000) {
      let deleteCount = 10000;
      for (const key of latCache.keys()) {
        latCache.delete(key);
        deleteCount--;
        if (deleteCount <= 0) break;
      }
    }
    latCache.set(cacheKey, lats);
  }
  return lats;
}

/** セルごとではなく値辞書の単位で配色する */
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

/** 値辞書の各エントリぶんの packed RGBA を前計算する（セル単位ではなく値単位でしか変わらないため） */
function buildDictionaryColors32(
  dictionary: unknown[],
  heatmapDomain: [number, number] | null,
  defaultColor: RGBAColor,
  stackDepth: number,
): Uint32Array {
  const dictionaryColors = buildDictionaryColors(dictionary, heatmapDomain);
  const packed = new Uint32Array(dictionary.length);
  for (let d = 0; d < dictionary.length; d++) {
    const cellColor = dictionaryColors[d] ?? defaultColor;
    const alpha = correctedAlpha(cellColor.a, stackDepth);
    packed[d] = packRGBA32(cellColor.r, cellColor.g, cellColor.b, alpha);
  }
  return packed;
}

type CellBuffers = {
  positions: Float64Array;
  colors32: Uint32Array;
  radii: Float32Array;
  zs: Uint8Array;
  fs: Int32Array;
  xs: Int32Array;
  ys: Int32Array;
  valueRefs: Uint32Array;
};

/**
 * z/f/x/y の範囲1つぶんをボクセルへ展開し、binary attributes に書き込む。
 * JSON 経路・Arrow 経路のどちらも、行の読み出し方が違うだけでこの展開処理は共通。
 */
function fillCellRange(
  buffers: CellBuffers,
  startIndex: number,
  z: number,
  fMin: number,
  fMax: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  valueRef: number,
  color32: number,
): number {
  const { positions, colors32, radii, zs, fs, xs, ys, valueRefs } = buffers;
  const n = 2 ** z;
  const zScale = 33554432 / n;
  const lonStep = 360 / n;
  const fCount = fMax - fMin + 1;
  let i = startIndex;

  for (let y = yMin; y <= yMax; y++) {
    const { maxLat, minLat } = latRangeFor(z, y, n);
    const radius = ((maxLat - minLat) * LAT_METERS) / 2;

    for (let x = xMin; x <= xMax; x++) {
      const maxLon = -180 + lonStep * (x + 1);

      zs.fill(z, i, i + fCount);
      xs.fill(x, i, i + fCount);
      ys.fill(y, i, i + fCount);
      radii.fill(radius, i, i + fCount);
      valueRefs.fill(valueRef, i, i + fCount);
      colors32.fill(color32, i, i + fCount);

      for (let f = fMin; f <= fMax; f++) {
        const p = i * 3;
        positions[p] = maxLon;
        positions[p + 1] = maxLat;
        positions[p + 2] = zScale * f;

        fs[i] = f;
        i++;
      }
    }
  }
  return i;
}

function tileByteLength(
  tile: Omit<TileBinary, "byteLength" | "dictionary">,
): number {
  return (
    tile.positions.byteLength +
    tile.colors.byteLength +
    tile.radii.byteLength +
    tile.zs.byteLength +
    tile.fs.byteLength +
    tile.xs.byteLength +
    tile.ys.byteLength +
    tile.valueRefs.byteLength
  );
}

function rangeOf(v: number | [number, number] | undefined): [number, number] {
  if (v === undefined) return [0, 0];
  if (typeof v === "number") return [v, v];
  return v.length > 1 ? [v[0], v[1]] : [v[0], v[0]];
}

function countCells(data: NonNullable<RawResponse["data"]>): number {
  let count = 0;
  for (const group of data) {
    for (const sid of group.spatialIds) {
      const [fMin, fMax] = rangeOf(sid.f);
      const [xMin, xMax] = rangeOf(sid.x);
      const [yMin, yMax] = rangeOf(sid.y);
      count += (fMax - fMin + 1) * (xMax - xMin + 1) * (yMax - yMin + 1);
    }
  }
  return count;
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

/** count 個ぶんの binary attributes 一式を、プールされた ArrayBuffer 上に確保する */
function allocateCellBuffers(
  count: number,
): CellBuffers & { colors: Uint8Array } {
  const positions = new Float64Array(getBuffer(count * 3 * 8), 0, count * 3);
  const colors = new Uint8Array(getBuffer(count * 4), 0, count * 4);
  const radii = new Float32Array(getBuffer(count * 4), 0, count);
  const zs = new Uint8Array(getBuffer(count), 0, count);
  const fs = new Int32Array(getBuffer(count * 4), 0, count);
  const xs = new Int32Array(getBuffer(count * 4), 0, count);
  const ys = new Int32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);
  const colors32 = new Uint32Array(colors.buffer);
  return { positions, colors, colors32, radii, zs, fs, xs, ys, valueRefs };
}

/**
 * レスポンス JSON を deck.gl の binary attributes へ直接展開する。
 * ボクセル1個ごとの JS オブジェクトは作らない。
 */
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "stackDepth">,
): TileBinary {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];
  const count = countCells(data);

  const buffers = allocateCellBuffers(count);
  const { positions, colors, radii, zs, fs, xs, ys, valueRefs } = buffers;

  const dictionaryColors32 = buildDictionaryColors32(
    dictionary,
    req.heatmapDomain,
    req.defaultColor,
    req.stackDepth,
  );

  let i = 0;
  for (const group of data) {
    const color32 = dictionaryColors32[group.valueRef];

    for (const sid of group.spatialIds) {
      const [fMin, fMax] = rangeOf(sid.f);
      const [xMin, xMax] = rangeOf(sid.x);
      const [yMin, yMax] = rangeOf(sid.y);

      i = fillCellRange(
        buffers,
        i,
        sid.z,
        fMin,
        fMax,
        xMin,
        xMax,
        yMin,
        yMax,
        group.valueRef,
        color32,
      );
    }
  }

  return {
    count,
    positions,
    colors,
    radii,
    zs,
    fs,
    xs,
    ys,
    valueRefs,
    dictionary,
    byteLength: tileByteLength({
      count,
      positions,
      colors,
      radii,
      zs,
      fs,
      xs,
      ys,
      valueRefs,
    }),
  };
}

type RangeColumns = ReturnType<typeof readRangeColumns>;

/**
 * 行 j の f/x/y 範囲を解決する。Max 列が null なら Min と同じ値（単一値扱い）にする。
 */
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

/** Range フォーマットの Arrow バッチから f/x/y の Min/Max 列を読み出す */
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

/**
 * Arrow の Table から直接バイナリを作る（オブジェクトアロケーションをゼロにする）
 *
 * z/fMin/xMin/yMin は Range フォーマットの契約上つねに埋まっている前提で直接読む。
 * fMax/xMax/yMax だけは「範囲を持たない単一値」を null で表すことがあるため、
 * その列自身の null ビットマップを見て未設定なら Min 側と同じ値にフォールバックする。
 */
export function buildTileBinaryFromArrow(
  table: Table,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "stackDepth">,
): TileBinary {
  const batches = table.batches.map(readRangeColumns);

  let count = 0;
  for (const cols of batches) {
    for (let j = 0; j < cols.numRows; j++) {
      const [fMin, fMax, xMin, xMax, yMin, yMax] = resolveRowRange(cols, j);
      count += (fMax - fMin + 1) * (xMax - xMin + 1) * (yMax - yMin + 1);
    }
  }

  const buffers = allocateCellBuffers(count);
  const { positions, colors, radii, zs, fs, xs, ys, valueRefs } = buffers;

  let i = 0;
  let dictionary: unknown[] = [];

  for (const [batchIndex, batch] of table.batches.entries()) {
    const cols = batches[batchIndex];

    const vColData = batch.getChild("value")?.data[0];
    const vRefCol = vColData?.dictionary as Vector;
    // value のインデックス(keys)を取り出す際は offset を加味する必要があります
    const vKeys = vColData?.values as Uint32Array;
    const vOffset = vColData?.offset ?? 0;

    // vRefCol.toArray() は数値辞書の場合 Float64Array を返す。TypedArray の
    // map はオブジェクトを返しても数値に強制変換してしまう(NaN 化)ため、
    // 通常の配列に変換してから色計算に渡す。
    dictionary = Array.from(vRefCol.toArray());
    const dictionaryColors32 = buildDictionaryColors32(
      dictionary,
      req.heatmapDomain,
      req.defaultColor,
      req.stackDepth,
    );

    for (let j = 0; j < cols.numRows; j++) {
      const z = cols.zs[j];
      const [fMin, fMax, xMin, xMax, yMin, yMax] = resolveRowRange(cols, j);
      const vKey = vKeys[j + vOffset];

      i = fillCellRange(
        buffers,
        i,
        z,
        fMin,
        fMax,
        xMin,
        xMax,
        yMin,
        yMax,
        vKey,
        dictionaryColors32[vKey],
      );
    }
  }

  return {
    count,
    positions,
    colors,
    radii,
    zs,
    fs,
    xs,
    ys,
    valueRefs,
    dictionary,
    byteLength: tileByteLength({
      count,
      positions,
      colors,
      radii,
      zs,
      fs,
      xs,
      ys,
      valueRefs,
    }),
  };
}
