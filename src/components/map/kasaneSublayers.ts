import { ScatterplotLayer } from "@deck.gl/layers";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";

/**
 * Kasaneタイルの描画層。
 * タイルデータ（VoxelGeometry[]）をdeck.glのサブレイヤーへ変換する。
 * 時空間IDはボクセル（面）ではなく、セル中心の点として描く。
 */

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

export function createScatterLayer(id: string, data: VoxelGeometry[]) {
  return new ScatterplotLayer({
    id: `${id}-scatter`,
    data,
    getPosition: (d: VoxelGeometry) => [
      d.points[0][0],
      d.points[0][1],
      d.altitude,
    ],
    getFillColor: (d: VoxelGeometry) => [
      d.color.r,
      d.color.g,
      d.color.b,
      d.color.a,
    ],
    radiusMinPixels: 2,
    radiusMaxPixels: 8,
    pickable: true,
  });
}
