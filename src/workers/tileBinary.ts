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

function getRange(
  val: number | [number, number] | undefined,
): [number, number] {
  if (val === undefined) return [0, 0];
  if (typeof val === "number") return [val, val];
  return val.length > 1 ? [val[0], val[1]] : [val[0], val[0]];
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
      const [fMin, fMax] = getRange(sid.f);
      const [xMin, xMax] = getRange(sid.x);
      const [yMin, yMax] = getRange(sid.y);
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
  const latCache = new Map<number, { maxLat: number; minLat: number }>();

  let i = 0;
  for (const group of data) {
    const cellColor = dictionaryColors[group.valueRef] ?? req.defaultColor;
    const alpha = correctedAlpha(cellColor.a, req.stackDepth);

    for (const sid of group.spatialIds) {
      const z = sid.z;
      const [fMin, fMax] = getRange(sid.f);
      const [xMin, xMax] = getRange(sid.x);
      const [yMin, yMax] = getRange(sid.y);
      const n = 2 ** z;

      for (let y = yMin; y <= yMax; y++) {
        let lats = latCache.get(y);
        if (!lats) {
          const maxLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
          const minLat =
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) /
            Math.PI;
          lats = { maxLat, minLat };
          latCache.set(y, lats);
        }
        const { maxLat, minLat } = lats;
        const radius = ((maxLat - minLat) * LAT_METERS) / 2;

        for (let x = xMin; x <= xMax; x++) {
          const maxLon = -180 + (360 / n) * (x + 1);

          for (let f = fMin; f <= fMax; f++) {
            const p = i * 3;
            positions[p] = maxLon;
            positions[p + 1] = maxLat;
            positions[p + 2] = (33554432 / n) * f;

            radii[i] = radius;

            const c = i * 4;
            colors[c] = cellColor.r;
            colors[c + 1] = cellColor.g;
            colors[c + 2] = cellColor.b;
            colors[c + 3] = alpha;

            zs[i] = z;
            fs[i] = f;
            xs[i] = x;
            ys[i] = y;
            valueRefs[i] = group.valueRef;
            i++;
          }
        }
      }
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
