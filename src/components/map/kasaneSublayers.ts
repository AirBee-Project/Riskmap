import { getKasaneWorkerPool } from "../../workers/kasaneWorkerPool";
import {
  type TileBinary,
  tileTransferables,
  voxelInfoAt,
} from "../../workers/kasaneWorkerProtocol";

export const KASANE_COLOR = { r: 220, g: 120, b: 20, a: 160 };

import { KasaneVoxelLayer } from "./KasaneVoxelLayer";

type TileVoxelData = {
  length: number;
  attributes: {
    instanceZs: { value: Uint8Array; size: number };
    instanceXMin: { value: Uint32Array; size: number };
    instanceXMax: { value: Uint32Array; size: number };
    instanceYMin: { value: Uint32Array; size: number };
    instanceYMax: { value: Uint32Array; size: number };
    instanceFMin: { value: Int32Array; size: number };
    instanceFMax: { value: Int32Array; size: number };
    instanceColors: { value: Uint8Array; size: number };
  };
  payload: TileBinary | null;
};

class PooledKasaneVoxelLayer<
  ExtraPropsT extends Record<string, unknown> = Record<string, unknown>,
> extends KasaneVoxelLayer<TileVoxelData, ExtraPropsT> {
  static layerName = "PooledKasaneVoxelLayer";

  finalizeState(
    context: Parameters<
      KasaneVoxelLayer<TileVoxelData, ExtraPropsT>["finalizeState"]
    >[0],
  ) {
    super.finalizeState(context);
    const data = this.props.data;
    if (data?.payload && data.payload.count > 0) {
      const buffers = tileTransferables(data.payload) as ArrayBuffer[];
      const workerId = getKasaneWorkerPool().getWorkerIdForTile(data.payload);
      getKasaneWorkerPool().release(buffers, workerId);
      data.payload = null;
    }
  }
}

export function createVoxelLayer(
  id: string,
  tile: TileBinary,
  pickable: boolean,
) {
  const data: TileVoxelData = {
    length: tile.count,
    attributes: {
      instanceZs: { value: tile.zs, size: 1 },
      instanceXMin: { value: tile.xMin, size: 1 },
      instanceXMax: { value: tile.xMax, size: 1 },
      instanceYMin: { value: tile.yMin, size: 1 },
      instanceYMax: { value: tile.yMax, size: 1 },
      instanceFMin: { value: tile.fMin, size: 1 },
      instanceFMax: { value: tile.fMax, size: 1 },
      instanceColors: { value: tile.colors, size: 4 },
    },
    payload: tile,
  };

  return new PooledKasaneVoxelLayer({
    id: `${id}-voxel`,
    data,
    pickable,
  });
}

/** binary attributes 縺ｧ縺ｯ繝懊け繧ｻ繝ｫ縺斐→縺ｮ繧ｪ繝悶ず繧ｧ繧ｯ繝医′辟｡縺・・縺ｧ index 縺九ｉ蠑輔￥ */
export function pickedVoxelInfo(info: {
  index: number;
  layer?: { props: { data?: unknown } } | null;
}): { voxelId: string; value: unknown } | null {
  const data = info.layer?.props?.data as TileVoxelData | undefined;
  if (!data?.payload) return null;
  return voxelInfoAt(data.payload, info.index);
}
