import type { Segment } from "../tracing/tileTrace";
import type { RGBAColor } from "../types/geometry/color";

/** 時間フィルタの番兵。相対秒なのでこの幅を超える区間は存在しない */
export const TIME_LIMIT = 1e9;

/** rangeId 1件 = 押し出しボクセル1個（頂点5個の閉じたリング） */
export type TileBinary = {
  count: number;
  /** count × 5頂点 × 3 (lon, lat, altitude) */
  positions: Float64Array;
  /** count × 5頂点 × 4 (RGBA)。binary では頂点ごとに必要 */
  colors: Uint8Array;
  /** count × 5頂点。高さ(m) */
  elevations: Float32Array;
  /** 各ボクセルの開始頂点index。count+1個 */
  startIndices: Uint32Array;
  /** ツールチップ用の空間ID範囲 */
  zs: Uint8Array;
  fMin: Int32Array;
  fMax: Int32Array;
  xMin: Uint32Array;
  xMax: Uint32Array;
  yMin: Uint32Array;
  yMax: Uint32Array;
  valueRefs: Uint32Array;
  /** count × 5頂点 × 2。timeOrigin からの相対秒 [開始, 終了]。非temporalでは null */
  timeSpans: Float32Array | null;
  dictionary: unknown[];
  /** deck.gl の maxCacheByteSize が参照する */
  byteLength: number;
};

export type TileJobRequest = {
  /** Worker には Vite の base が効かないため解決済みで渡す */
  url: string;
  token: string;
  body: unknown;
  /** null なら defaultColor 固定 */
  heatmapDomain: [number, number] | null;
  defaultColor: RGBAColor;
  /** W3C Trace Context。Kasane 側の分散トレースに連結するため fetch にそのまま付与する */
  traceparent: string;
  /** 時間の基準秒。null なら時間属性を作らない。float32 の精度を保つため相対化に使う */
  timeOrigin: number | null;
};

export type KasaneWorkerInput =
  | { type: "FETCH_TILE"; jobId: number; payload: TileJobRequest }
  | { type: "CANCEL"; jobId: number }
  | { type: "RELEASE_BUFFERS"; buffers: ArrayBuffer[] };

export type KasaneWorkerOutput =
  | {
      type: "TILE_RESULT";
      jobId: number;
      payload: TileBinary;
      /** trigger→paint のトレース内訳。Worker 内で計測できた区間だけが積まれる */
      segments: Segment[];
    }
  | {
      type: "TILE_ERROR";
      jobId: number;
      /** HTTP エラーなら status、それ以外は null */
      status: number | null;
      message: string;
    }
  | { type: "TILE_ABORTED"; jobId: number };

export function tileTransferables(tile: TileBinary): Transferable[] {
  const buffers: Transferable[] = [
    tile.positions.buffer,
    tile.colors.buffer,
    tile.elevations.buffer,
    tile.startIndices.buffer,
    tile.zs.buffer,
    tile.fMin.buffer,
    tile.fMax.buffer,
    tile.xMin.buffer,
    tile.xMax.buffer,
    tile.yMin.buffer,
    tile.yMax.buffer,
    tile.valueRefs.buffer,
  ];
  if (tile.timeSpans) buffers.push(tile.timeSpans.buffer);
  return buffers;
}

/** voxelToIdString と同じ表記。範囲は min:max、単一値はそのまま */
function axisRange(min: number, max: number): string {
  return min === max ? String(min) : `${min}:${max}`;
}

export function voxelInfoAt(
  tile: TileBinary,
  index: number,
): { voxelId: string; value: unknown } | null {
  if (index < 0 || index >= tile.count) return null;
  const f = axisRange(tile.fMin[index], tile.fMax[index]);
  const x = axisRange(tile.xMin[index], tile.xMax[index]);
  const y = axisRange(tile.yMin[index], tile.yMax[index]);
  return {
    voxelId: `${tile.zs[index]}/${f}/${x}/${y}`,
    value: tile.dictionary[tile.valueRefs[index]],
  };
}

export const EMPTY_TILE: TileBinary = {
  count: 0,
  positions: new Float64Array(0),
  colors: new Uint8Array(0),
  elevations: new Float32Array(0),
  startIndices: new Uint32Array(1),
  zs: new Uint8Array(0),
  fMin: new Int32Array(0),
  fMax: new Int32Array(0),
  xMin: new Uint32Array(0),
  xMax: new Uint32Array(0),
  yMin: new Uint32Array(0),
  yMax: new Uint32Array(0),
  valueRefs: new Uint32Array(0),
  timeSpans: null,
  dictionary: [],
  byteLength: 0,
};
