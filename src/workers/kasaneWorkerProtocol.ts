import type { Segment } from "../tracing/tileTrace";
import type { RGBAColor } from "../types/geometry/color";

/** ScatterplotLayer の binary attributes にそのまま渡せる形 */
export type TileBinary = {
  count: number;
  /** count × 3 (lon, lat, altitude) */
  positions: Float64Array;
  /** count × 4 (RGBA) */
  colors: Uint8Array;
  /** count（メートル） */
  radii: Float32Array;
  zs: Uint8Array;
  fs: Int32Array;
  xs: Int32Array;
  ys: Int32Array;
  valueRefs: Uint32Array;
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
  stackDepth: number;
  /** W3C Trace Context。Kasane 側の分散トレースに連結するため fetch にそのまま付与する */
  traceparent: string;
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
  return [
    tile.positions.buffer,
    tile.colors.buffer,
    tile.radii.buffer,
    tile.zs.buffer,
    tile.fs.buffer,
    tile.xs.buffer,
    tile.ys.buffer,
    tile.valueRefs.buffer,
  ];
}

export function voxelInfoAt(
  tile: TileBinary,
  index: number,
): { voxelId: string; value: unknown } | null {
  if (index < 0 || index >= tile.count) return null;
  return {
    voxelId: `${tile.zs[index]}/${tile.fs[index]}/${tile.xs[index]}/${tile.ys[index]}`,
    value: tile.dictionary[tile.valueRefs[index]],
  };
}

export const EMPTY_TILE: TileBinary = {
  count: 0,
  positions: new Float64Array(0),
  colors: new Uint8Array(0),
  radii: new Float32Array(0),
  zs: new Uint8Array(0),
  fs: new Int32Array(0),
  xs: new Int32Array(0),
  ys: new Int32Array(0),
  valueRefs: new Uint32Array(0),
  dictionary: [],
  byteLength: 0,
};
