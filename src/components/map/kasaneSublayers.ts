import { ScatterplotLayer } from "@deck.gl/layers";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";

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
    // 常にカメラへ正対させ、傾けても潰れず球のように見せる
    billboard: true,
    pickable: true,
  });
}
