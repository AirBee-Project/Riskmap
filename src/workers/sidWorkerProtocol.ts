import type { NumericValueType } from "../api/sid/catalog";
import type { FalloffConfig, IntColorScale } from "../stores/layerStore";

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
  dictionary: unknown[];
  /** deck.gl の maxCacheByteSize が参照する */
  byteLength: number;
};

/** Worker に渡すレイヤー。クラスのインスタンスは構造化クローンできないので素の値だけにする */
export type QueryLayerSpec = {
  url: string;
  valueType: NumericValueType;
  falloff: FalloffConfig;
  intScale: IntColorScale;
};

export type TileJobRequest = {
  layers: QueryLayerSpec[];
  /** 取得するタイル。RangeId.parse で復元できる文字列 */
  tile: string;
  outputZoom: number;
  heatmapDomain: [number, number];
};

export type SidWorkerInput =
  | { type: "FETCH_TILE"; jobId: number; payload: TileJobRequest }
  | { type: "CANCEL"; jobId: number }
  | { type: "RELEASE_BUFFERS"; buffers: ArrayBuffer[] };

export type SidWorkerOutput =
  | {
      type: "TILE_RESULT";
      jobId: number;
      payload: TileBinary;
    }
  | { type: "TILE_ERROR"; jobId: number; message: string }
  | { type: "TILE_ABORTED"; jobId: number };

export function tileTransferables(tile: TileBinary): Transferable[] {
  return [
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
  dictionary: [],
  byteLength: 0,
};
