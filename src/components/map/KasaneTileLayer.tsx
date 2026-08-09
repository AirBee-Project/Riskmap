import { TileLayer } from "@deck.gl/geo-layers";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLayerStore } from "../../stores/layerStore";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";
import { createScatterLayer } from "./kasaneSublayers";
import {
  cellSizeMeters,
  createMergedQuery,
  createWorker,
  fetchTileDataForLayer,
  tileOutputZoom,
} from "./kasaneTileData";

/** 粗い1枚より細かい複数枚のほうがサーバーが速い */
const QUERY_ZOOM_OFFSET = 1;

export function useKasaneTileLayer() {
  const layers = useLayerStore((s) => s.layers);
  const queryRevision = useLayerStore((s) => s.queryRevision);
  const cacheRevision = useLayerStore((s) => s.cacheRevision);
  const setLoading = useLayerStore((s) => s.setLoading);

  const loadingCount = useRef(0);

  const incrementLoading = useCallback(() => {
    loadingCount.current++;
    if (loadingCount.current === 1) setLoading(true);
  }, [setLoading]);
  const decrementLoading = useCallback(() => {
    loadingCount.current = Math.max(0, loadingCount.current - 1);
    if (loadingCount.current === 0) setLoading(false);
  }, [setLoading]);

  const workerPool = useRef<Worker[]>([]);

  useEffect(() => {
    workerPool.current = Array.from({ length: 4 }, createWorker);
    return () => {
      for (const w of workerPool.current) {
        w.terminate();
      }
      workerPool.current = [];
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 保存時(queryRevision)だけ組み直す
  const merged = useMemo(
    () => createMergedQuery(useLayerStore.getState().layers),
    [queryRevision],
  );

  return useMemo(() => {
    if (!merged || layers.length === 0) return [];

    return [
      new TileLayer<VoxelGeometry[]>({
        id: `kasane-merged-tile-layer-${merged.key}-${cacheRevision}`,
        data: null,
        maxZoom: merged.maxZoom,
        zoomOffset: QUERY_ZOOM_OFFSET,
        tileSize: 256,
        maxCacheSize: 48,
        maxRequests: 4,

        refinementStrategy: "best-available",

        getTileData: (tile) =>
          fetchTileDataForLayer(
            tile,
            merged,
            workerPool.current,
            incrementLoading,
            decrementLoading,
          ),

        renderSubLayers: (props) => {
          const tileData = props.data as VoxelGeometry[] | null;
          if (!tileData || tileData.length === 0) return null;
          const { north, south } = props.tile.bbox as {
            north: number;
            south: number;
          };
          const cellMeters = cellSizeMeters(
            tileOutputZoom(props.tile.index.z, merged.maxZoom),
            (north + south) / 2,
          );
          return createScatterLayer(props.id, tileData, cellMeters);
        },

        updateTriggers: {
          getTileData: [merged.key, cacheRevision],
        },
      }),
    ];
  }, [
    merged,
    layers.length,
    cacheRevision,
    incrementLoading,
    decrementLoading,
  ]);
}
