import { ScatterplotLayer } from "@deck.gl/layers";
import { getKasaneWorkerPool } from "../../workers/kasaneWorkerPool";
import {
  type TileBinary,
  tileTransferables,
  voxelInfoAt,
} from "../../workers/kasaneWorkerProtocol";

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

/**
 * Worker が作った TypedArray をそのまま渡す binary attributes。
 * payload は picking で空間IDを引くために持たせている（deck.gl は無視する）。
 */
type TileScatterData = {
  length: number;
  attributes: {
    getPosition: { value: Float64Array; size: number };
    getFillColor: { value: Uint8Array; size: number };
    getRadius: { value: Float32Array; size: number };
  };
  payload: TileBinary | null;
};

class PooledScatterplotLayer<
  ExtraPropsT extends Record<string, unknown> = Record<string, unknown>,
> extends ScatterplotLayer<ExtraPropsT> {
  finalizeState(
    context: Parameters<ScatterplotLayer<ExtraPropsT>["finalizeState"]>[0],
  ) {
    super.finalizeState(context);
    const data = this.props.data as unknown as TileScatterData;
    if (data?.payload && data.payload.count > 0) {
      const buffers = tileTransferables(data.payload) as ArrayBuffer[];
      const workerId = getKasaneWorkerPool().getWorkerIdForTile(data.payload);
      getKasaneWorkerPool().release(buffers, workerId);
      // メインスレッドでバッファが Detach されるため、picking 時の Use-After-Transfer を防ぐ
      data.payload = null;
    }
  }
}

export function createScatterLayer(
  id: string,
  tile: TileBinary,
  pickable: boolean,
) {
  const data: TileScatterData = {
    length: tile.count,
    attributes: {
      getPosition: { value: tile.positions, size: 3 },
      getFillColor: { value: tile.colors, size: 4 },
      getRadius: { value: tile.radii, size: 1 },
    },
    payload: tile,
  };

  return new PooledScatterplotLayer({
    id: `${id}-scatter`,
    data: data as unknown as ScatterplotLayer["props"]["data"],
    radiusMinPixels: 1,
    antialiasing: false,
    radiusMaxPixels: 24,
    billboard: true,
    // 有効にするとセル数ぶんの picking color を CPU で作るので、使わないときは切る
    pickable,
    parameters: { depthWriteEnabled: false },
  });
}

/** binary attributes ではセルごとのオブジェクトが無いので index から引く */
export function pickedVoxelInfo(info: {
  index: number;
  layer?: { props: { data?: unknown } } | null;
}): { voxelId: string; value: unknown } | null {
  const data = info.layer?.props?.data as TileScatterData | undefined;
  if (!data?.payload) return null;
  return voxelInfoAt(data.payload, info.index);
}
