import { ScatterplotLayer } from "@deck.gl/layers";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

export function createScatterLayer(
  id: string,
  data: VoxelGeometry[],
  cellMeters: number,
) {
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
    getRadius: cellMeters / 2,
    radiusMinPixels: 1,
    radiusMaxPixels: 24,
    billboard: true,
    pickable: true,
    updateTriggers: { getRadius: cellMeters },
  });
}
