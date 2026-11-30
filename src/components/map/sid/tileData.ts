// 1タイルぶんのデータを取ってくる。クエリの評価と TileBinary への変換は Worker が担当する。

import { RangeId, ZoomLevel } from "@airbee-project/spatial-id/spatial-id";
import { SID_MAX_ZOOM } from "../../../api/sid/catalog";
import type { Layer } from "../../../stores/layerStore";
import { getSidWorkerClient } from "../../../workers/sidWorkerPool";
import {
  EMPTY_TILE,
  type QueryLayerSpec,
  type TileBinary,
} from "../../../workers/sidWorkerProtocol";

const HEATMAP_DOMAIN: [number, number] = [0, 100];

/** 2^6=64分割で1セル約2px。これ以上細かくしても画面に出ない */
const TILE_DETAIL_LEVELS = 6;

export function tileOutputZoom(tileZ: number): number {
  return Math.min(SID_MAX_ZOOM, tileZ + TILE_DETAIL_LEVELS);
}

export function toLayerSpecs(layers: Layer[]): QueryLayerSpec[] {
  return layers.map((layer) => ({
    url: layer.table.url,
    valueType: layer.table.valueType,
    falloff: layer.falloff,
    intScale: layer.intScale,
  }));
}

/** 高さは実用範囲（-2000m〜10000m）に絞る。範囲外のタイルは null */
function calculateRangeId(z: number, x: number, y: number): RangeId | null {
  const zoom = ZoomLevel.create(z);
  if (x < 0 || x > zoom.xyMax() || y < 0 || y > zoom.xyMax()) return null;

  const resolution = 33554432 / 2 ** z;
  return RangeId.create(
    z,
    [
      Math.max(zoom.fMin(), Math.floor(-2000 / resolution)),
      Math.min(zoom.fMax(), Math.ceil(10000 / resolution)),
    ],
    x,
    y,
  );
}

export async function fetchTileDataForLayer(
  tile: { index: { x: number; y: number; z: number }; signal?: AbortSignal },
  specs: QueryLayerSpec[],
  incrementLoading: () => void,
  decrementLoading: () => void,
): Promise<TileBinary> {
  const { x, y, z } = tile.index;

  const rangeId = calculateRangeId(z, x, y);
  if (!rangeId) {
    return EMPTY_TILE;
  }

  incrementLoading();
  try {
    return await getSidWorkerClient().run(
      {
        layers: specs,
        tile: rangeId.toString(),
        outputZoom: tileOutputZoom(z),
        heatmapDomain: HEATMAP_DOMAIN,
      },
      tile.signal,
    );
  } catch (e) {
    if ((e as Error).name === "AbortError") {
      throw e;
    }
    console.error("Sid tile load error:", e);
    return EMPTY_TILE;
  } finally {
    decrementLoading();
  }
}
