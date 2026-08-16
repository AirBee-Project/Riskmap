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

function rangeMin(val: number | [number, number] | undefined): number {
  if (val === undefined) return 0;
  return typeof val === "number" ? val : val[0];
}

function rangeMax(val: number | [number, number] | undefined): number {
  if (val === undefined) return 0;
  if (typeof val === "number") return val;
  return val.length > 1 ? val[1] : val[0];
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
export function buildTileBinary(
  json: RawResponse,
  req: Pick<TileJobRequest, "heatmapDomain" | "defaultColor" | "stackDepth">,
): TileBinary {
  const dictionary = json.dictionary ?? [];
  const data = json.data ?? [];

  let count = 0;
  for (const group of data) {
    count += group.spatialIds.length;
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

  let i = 0;
  for (const group of data) {
    const cellColor = dictionaryColors[group.valueRef] ?? req.defaultColor;
    const alpha = correctedAlpha(cellColor.a, req.stackDepth);

    for (const sid of group.spatialIds) {
      const z = sid.z;
      const fMin = rangeMin(sid.f);
      const xMin = rangeMin(sid.x);
      const yMin = rangeMin(sid.y);
      const n = 2 ** z;

      // ScatterplotLayer に渡す中心はセルの北東角
      const maxLon = -180 + (360 / n) * (rangeMax(sid.x) + 1);
      const maxLat =
        (Math.atan(Math.sinh(Math.PI - (yMin / n) * 2 * Math.PI)) * 180) /
        Math.PI;
      const minLat =
        (Math.atan(
          Math.sinh(Math.PI - ((rangeMax(sid.y) + 1) / n) * 2 * Math.PI),
        ) *
          180) /
        Math.PI;

      const p = i * 3;
      positions[p] = maxLon;
      positions[p + 1] = maxLat;
      positions[p + 2] = (33554432 / n) * fMin;

      radii[i] = ((maxLat - minLat) * LAT_METERS) / 2;

      const c = i * 4;
      colors[c] = cellColor.r;
      colors[c + 1] = cellColor.g;
      colors[c + 2] = cellColor.b;
      colors[c + 3] = alpha;

      zs[i] = z;
      fs[i] = fMin;
      xs[i] = xMin;
      ys[i] = yMin;
      valueRefs[i] = group.valueRef;
      i++;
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
