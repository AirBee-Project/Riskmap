import { SolidPolygonLayer } from "@deck.gl/layers";
import { getSidWorkerClient } from "../../../workers/sidWorkerPool";
import {
  type TileBinary,
  tileTransferables,
  voxelInfoAt,
} from "../../../workers/sidWorkerProtocol";

/** getPolygon 以外は頂点ごとの値が要る。payload は picking 用で deck.gl は無視する */
type TileVoxelData = {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPolygon: { value: Float64Array; size: number };
    getFillColor: { value: Uint8Array; size: number };
    getElevation: { value: Float32Array; size: number };
  };
  payload: TileBinary | null;
};

class PooledSolidPolygonLayer<
  ExtraPropsT extends Record<string, unknown> = Record<string, unknown>,
> extends SolidPolygonLayer<ExtraPropsT> {
  finalizeState(
    context: Parameters<SolidPolygonLayer<ExtraPropsT>["finalizeState"]>[0],
  ) {
    super.finalizeState(context);
    const data = this.props.data as unknown as TileVoxelData;
    if (data?.payload && data.payload.count > 0) {
      const buffers = tileTransferables(data.payload) as ArrayBuffer[];
      getSidWorkerClient().release(buffers);
      // メインスレッドでバッファが Detach されるため、picking 時の Use-After-Transfer を防ぐ
      data.payload = null;
    }
  }
}

/**
 * data の参照が変わると deck.gl は三角形分割からやり直す。
 * 時刻の更新でレイヤを作り直しても分割が走らないよう、タイルごとに使い回す。
 */
const dataCache = new WeakMap<TileBinary, TileVoxelData>();

function voxelData(tile: TileBinary): TileVoxelData {
  const cached = dataCache.get(tile);
  if (cached) return cached;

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
  dataCache.set(tile, data);
  return data;
}

export function createVoxelLayer(
  id: string,
  tile: TileBinary,
  pickable: boolean,
) {
  const data = voxelData(tile);

  return new PooledSolidPolygonLayer({
    id: `${id}-voxel`,
    data: data as unknown as SolidPolygonLayer["props"]["data"],
    positionFormat: "XYZ",
    _normalize: false,
    _windingOrder: "CCW",
    extruded: true,
    wireframe: false,
    elevationScale: 1,
    material: {
      ambient: 1,
      diffuse: 0,
      shininess: 1,
      specularColor: [0, 0, 0],
    },
    // ボクセルの裏まで描画するか（, depthWriteEnabled: true）
    parameters: { cullMode: "back" },
    // 有効にするとボクセル数ぶんの picking color を作るので、使わないときは切る
    pickable,
  });
}

/**
 * binary attributes ではボクセルごとのオブジェクトが無いので index から引く。
 */
export function pickedVoxelInfo(info: {
  index: number;
  sourceLayer?: { props: { data?: unknown } } | null;
}): { voxelId: string; value: unknown } | null {
  const data = info.sourceLayer?.props?.data as TileVoxelData | undefined;
  if (!data?.payload) return null;
  return voxelInfoAt(data.payload, info.index);
}
