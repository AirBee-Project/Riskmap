import type { RGBAColor } from "../types/geometry/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import type { TileBinary, TileJobRequest } from "./kasaneWorkerProtocol";

const LAT_METERS = 111320;

/** 最大値のセル */
const STACK_PEAK_ALPHA = 100;

/**
 * 柱1本ぶんの合成が単セルと同じ不透明度になるよう、1枚あたりを割り戻す。
 */
export function correctedAlpha(alpha: number, depth: number): number {
  if (depth <= 1) return alpha;
  if (alpha >= 255) return STACK_PEAK_ALPHA;
  return Math.round(255 * (1 - (1 - alpha / 255) ** (1 / depth)));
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

const latCache = new Map<string, { maxLat: number; minLat: number }>();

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

/**
 * レスポンス JSON を deck.gl の binary attributes へ直接展開する。
 * ボクセル1個ごとの JS オブジェクトは作らない。
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: パフォーマンスと可読性のためネストを許容
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "stackDepth">,
): TileBinary {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];

  let count = 0;
  for (const group of data) {
    for (const sid of group.spatialIds) {
      const fMin =
        sid.f === undefined ? 0 : typeof sid.f === "number" ? sid.f : sid.f[0];
      const fMax =
        sid.f === undefined
          ? 0
          : typeof sid.f === "number"
            ? sid.f
            : sid.f.length > 1
              ? sid.f[1]
              : sid.f[0];
      const xMin =
        sid.x === undefined ? 0 : typeof sid.x === "number" ? sid.x : sid.x[0];
      const xMax =
        sid.x === undefined
          ? 0
          : typeof sid.x === "number"
            ? sid.x
            : sid.x.length > 1
              ? sid.x[1]
              : sid.x[0];
      const yMin =
        sid.y === undefined ? 0 : typeof sid.y === "number" ? sid.y : sid.y[0];
      const yMax =
        sid.y === undefined
          ? 0
          : typeof sid.y === "number"
            ? sid.y
            : sid.y.length > 1
              ? sid.y[1]
              : sid.y[0];
      count += (fMax - fMin + 1) * (xMax - xMin + 1) * (yMax - yMin + 1);
    }
  }

  const positions = new Float64Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const radii = new Float32Array(count);
  const zs = new Uint8Array(count);
  const fs = new Int32Array(count);
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  const valueRefs = new Uint32Array(count);

  const dictionaryColors = buildDictionaryColors(dictionary, req.heatmapDomain);
  const colors32 = new Uint32Array(colors.buffer);

  let latCacheHit = 0;
  let latCacheMiss = 0;

  let i = 0;
  for (const group of data) {
    const cellColor = dictionaryColors[group.valueRef] ?? req.defaultColor;
    const alpha = correctedAlpha(cellColor.a, req.stackDepth);

    const colorBuf = new Uint8Array([
      cellColor.r,
      cellColor.g,
      cellColor.b,
      alpha,
    ]);
    const color32 = new Uint32Array(colorBuf.buffer)[0];

    for (const sid of group.spatialIds) {
      const z = sid.z;
      const fMin =
        sid.f === undefined ? 0 : typeof sid.f === "number" ? sid.f : sid.f[0];
      const fMax =
        sid.f === undefined
          ? 0
          : typeof sid.f === "number"
            ? sid.f
            : sid.f.length > 1
              ? sid.f[1]
              : sid.f[0];
      const xMin =
        sid.x === undefined ? 0 : typeof sid.x === "number" ? sid.x : sid.x[0];
      const xMax =
        sid.x === undefined
          ? 0
          : typeof sid.x === "number"
            ? sid.x
            : sid.x.length > 1
              ? sid.x[1]
              : sid.x[0];
      const yMin =
        sid.y === undefined ? 0 : typeof sid.y === "number" ? sid.y : sid.y[0];
      const yMax =
        sid.y === undefined
          ? 0
          : typeof sid.y === "number"
            ? sid.y
            : sid.y.length > 1
              ? sid.y[1]
              : sid.y[0];

      const n = 2 ** z;
      const zScale = 33554432 / n;
      const lonStep = 360 / n;
      const fCount = fMax - fMin + 1;

      for (let y = yMin; y <= yMax; y++) {
        const cacheKey = `${z}-${y}`;
        let lats = latCache.get(cacheKey);
        if (!lats) {
          latCacheMiss++;
          const maxLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
          const minLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) /
            Math.PI;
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
        } else {
          latCacheHit++;
        }
        const { maxLat, minLat } = lats;
        const radius = ((maxLat - minLat) * LAT_METERS) / 2;

        for (let x = xMin; x <= xMax; x++) {
          const maxLon = -180 + lonStep * (x + 1);

          zs.fill(z, i, i + fCount);
          xs.fill(x, i, i + fCount);
          ys.fill(y, i, i + fCount);
          radii.fill(radius, i, i + fCount);
          valueRefs.fill(group.valueRef, i, i + fCount);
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
    }
  }

  const totalLatAccess = latCacheHit + latCacheMiss;
  if (totalLatAccess > 0) {
    const hitRate = ((latCacheHit / totalLatAccess) * 100).toFixed(2);
    console.log(
      `[latCache] Hit: ${latCacheHit}, Miss: ${latCacheMiss}, Hit Rate: ${hitRate}%`,
    );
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
    byteLength:
      positions.byteLength +
      colors.byteLength +
      radii.byteLength +
      zs.byteLength +
      fs.byteLength +
      xs.byteLength +
      valueRefs.byteLength,
  };
}

/**
 * Arrow の Table から直接バイナリを作る（オブジェクトアロケーションをゼロにする）
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: パフォーマンスと可読性のためネストを許容
export function buildTileBinaryFromArrow(
  table: import("apache-arrow").Table,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "stackDepth">,
): TileBinary {
  let count = 0;
  for (const batch of table.batches) {
    const fMins = batch.getChild("fMin")?.data[0].values as Int32Array;
    const fMaxs = batch.getChild("fMax")?.data[0].values as Int32Array;
    const xMins = batch.getChild("xMin")?.data[0].values as Uint32Array;
    const xMaxs = batch.getChild("xMax")?.data[0].values as Uint32Array;
    const yMins = batch.getChild("yMin")?.data[0].values as Uint32Array;
    const yMaxs = batch.getChild("yMax")?.data[0].values as Uint32Array;

    for (let j = 0; j < batch.numRows; j++) {
      count +=
        (fMaxs[j] - fMins[j] + 1) *
        (xMaxs[j] - xMins[j] + 1) *
        (yMaxs[j] - yMins[j] + 1);
    }
  }

  const positions = new Float64Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const radii = new Float32Array(count);
  const zs = new Uint8Array(count);
  const fs = new Int32Array(count);
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  const valueRefs = new Uint32Array(count);

  const colors32 = new Uint32Array(colors.buffer);
  let latCacheHit = 0;
  let latCacheMiss = 0;
  let i = 0;

  for (const batch of table.batches) {
    const zCol = batch.getChild("z")?.data[0].values as Uint8Array;
    const fMins = batch.getChild("fMin")?.data[0].values as Int32Array;
    const fMaxs = batch.getChild("fMax")?.data[0].values as Int32Array;
    const xMins = batch.getChild("xMin")?.data[0].values as Uint32Array;
    const xMaxs = batch.getChild("xMax")?.data[0].values as Uint32Array;
    const yMins = batch.getChild("yMin")?.data[0].values as Uint32Array;
    const yMaxs = batch.getChild("yMax")?.data[0].values as Uint32Array;
    const vRefCol = batch.getChild("value")?.data[0]
      .dictionary as import("apache-arrow").Vector;
    const vKeys = batch.getChild("value")?.data[0].values as Uint32Array;

    const dictionary = vRefCol.toArray();
    const dictionaryColors = buildDictionaryColors(
      dictionary,
      req.heatmapDomain,
    );

    const len = batch.numRows;
    for (let j = 0; j < len; j++) {
      const z = zCol[j];
      const fMin = fMins[j];
      const fMax = fMaxs[j];
      const xMin = xMins[j];
      const xMax = xMaxs[j];
      const yMin = yMins[j];
      const yMax = yMaxs[j];
      const vKey = vKeys[j];

      const cellColor = dictionaryColors[vKey] ?? req.defaultColor;
      const alpha = correctedAlpha(cellColor.a, req.stackDepth);
      const colorBuf = new Uint8Array([
        cellColor.r,
        cellColor.g,
        cellColor.b,
        alpha,
      ]);
      const color32 = new Uint32Array(colorBuf.buffer)[0];

      const n = 2 ** z;
      const zScale = 33554432 / n;
      const lonStep = 360 / n;
      const fCount = fMax - fMin + 1;

      for (let y = yMin; y <= yMax; y++) {
        const cacheKey = `${z}-${y}`;
        let lats = latCache.get(cacheKey);
        if (!lats) {
          latCacheMiss++;
          const maxLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
          const minLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) /
            Math.PI;
          lats = { maxLat, minLat };
          latCache.set(cacheKey, lats);
        } else {
          latCacheHit++;
        }
        const { maxLat, minLat } = lats;
        const radius = ((maxLat - minLat) * LAT_METERS) / 2;

        for (let x = xMin; x <= xMax; x++) {
          const maxLon = -180 + lonStep * (x + 1);

          zs.fill(z, i, i + fCount);
          xs.fill(x, i, i + fCount);
          ys.fill(y, i, i + fCount);
          radii.fill(radius, i, i + fCount);
          valueRefs.fill(vKey, i, i + fCount);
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
    }
  }

  const totalLatAccess = latCacheHit + latCacheMiss;
  if (totalLatAccess > 0) {
    const hitRate = ((latCacheHit / totalLatAccess) * 100).toFixed(2);
    console.log(
      `[latCache Arrow] Hit: ${latCacheHit}, Miss: ${latCacheMiss}, Hit Rate: ${hitRate}%`,
    );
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
    dictionary: [], // Workerからは辞書自体を返さなくても良い（色は計算済み）
    byteLength:
      positions.byteLength +
      colors.byteLength +
      radii.byteLength +
      zs.byteLength +
      fs.byteLength +
      xs.byteLength +
      ys.byteLength +
      valueRefs.byteLength,
  };
}
