import { ScatterplotLayer } from "@deck.gl/layers";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

const LAT_METERS = 111320;

/** singleId でも z は混在するので、セルごとの実寸から半径を出す */
function cellRadius(d: VoxelGeometry): number {
  return (Math.abs(d.points[0][1] - d.points[2][1]) * LAT_METERS) / 2;
}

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
    getRadius: cellRadius,
    radiusMinPixels: 1,
    antialiasing: false,
    radiusMaxPixels: 24,
    billboard: true,
    pickable: true,
    parameters: { depthWriteEnabled: false },
  });
}
