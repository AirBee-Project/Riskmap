import { TileLayer } from "@deck.gl/geo-layers";
import { useCallback, useMemo, useRef } from "react";
import { useLayerStore } from "../../stores/layerStore";
import { useSpatialIdGroupStore } from "../../stores/spatialIdGroupStores";
import type { TileBinary } from "../../workers/kasaneWorkerProtocol";
import { createScatterLayer } from "./kasaneSublayers";
import { createMergedQuery, fetchTileDataForLayer } from "./kasaneTileData";

const QUERY_ZOOM_OFFSET = 0;

const Z_RANGE: [number, number] = [-50, 500];

/** タイル枚数ではなくメモリ量で打ち切る。TileBinary.byteLength を見る */
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

/** 中断が効くので、取り消される前提で短くしてよい */
const TILE_DEBOUNCE_MS = 50;

export function useKasaneTileLayer() {
  const layers = useLayerStore((s) => s.layers);
  const queryRevision = useLayerStore((s) => s.queryRevision);
  const cacheRevision = useLayerStore((s) => s.cacheRevision);
  const setLoading = useLayerStore((s) => s.setLoading);
  const pickable = useSpatialIdGroupStore((s) => s.pickable);

  const loadingCount = useRef(0);

  const incrementLoading = useCallback(() => {
    loadingCount.current++;
    if (loadingCount.current === 1) setLoading(true);
  }, [setLoading]);
  const decrementLoading = useCallback(() => {
    loadingCount.current = Math.max(0, loadingCount.current - 1);
    if (loadingCount.current === 0) setLoading(false);
  }, [setLoading]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 保存時(queryRevision)だけ組み直す
  const merged = useMemo(
    () => createMergedQuery(useLayerStore.getState().layers),
    [queryRevision],
  );

  return useMemo(() => {
    if (!merged || layers.length === 0) return [];

    return [
      new TileLayer<TileBinary>({
        // id が変わるとタイルキャッシュも捨てられる = キャッシュクリアの実体
        id: `kasane-merged-tile-layer-${merged.key}-${cacheRevision}`,
        data: null,
        maxZoom: merged.maxZoom,
        zoomOffset: QUERY_ZOOM_OFFSET,
        zRange: Z_RANGE,
        tileSize: 256,
        maxCacheByteSize: MAX_CACHE_BYTES,
        maxRequests: 20,
        pickable,

        refinementStrategy: "no-overlap",
        debounceTime: TILE_DEBOUNCE_MS,

        getTileData: (tile) =>
          fetchTileDataForLayer(
            tile,
            merged,
            incrementLoading,
            decrementLoading,
          ),

        renderSubLayers: (props) => {
          const tileData = props.data as TileBinary | null;
          if (!tileData || tileData.count === 0) return null;
          return createScatterLayer(
            props.id,
            tileData,
            Boolean(props.pickable),
          );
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
    pickable,
    incrementLoading,
    decrementLoading,
  ]);
}
