import { SolidPolygonLayer } from "@deck.gl/layers";
import {
  type TileBinary,
  voxelInfoAt,
} from "../../workers/kasaneWorkerProtocol";

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

/** getPolygon 以外は頂点ごとの値が要る。payload は picking 用で deck.gl は無視する */
type TileVoxelData = {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPolygon: { value: Float64Array; size: number };
    getFillColor: { value: Uint8Array; size: number };
    getElevation: { value: Float32Array; size: number };
  };
  payload: TileBinary;
};

export function createVoxelLayer(
  id: string,
  tile: TileBinary,
  pickable: boolean,
) {
  const data: TileVoxelData = {
    length: tile.count,
    startIndices: tile.startIndices,
    attributes: {
      getPolygon: { value: tile.positions, size: 3 },
      getFillColor: { value: tile.colors, size: 4 },
      getElevation: { value: tile.elevations, size: 1 },
    },
    payload: tile,
  };

  return new SolidPolygonLayer({
    id: `${id}-voxel`,
    data: data as unknown as SolidPolygonLayer["props"]["data"],
    positionFormat: "XYZ",
    extruded: true,
    wireframe: false,
    elevationScale: 1,
    // 有効にするとボクセル数ぶんの picking color を作るので、使わないときは切る
    pickable,
  });
}

/** binary attributes ではボクセルごとのオブジェクトが無いので index から引く */
export function pickedVoxelInfo(info: {
  index: number;
  layer?: { props: { data?: unknown } } | null;
}): { voxelId: string; value: unknown } | null {
  const data = info.layer?.props?.data as TileVoxelData | undefined;
  if (!data?.payload) return null;
  return voxelInfoAt(data.payload, info.index);
}
