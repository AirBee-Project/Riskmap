import { TileLayer, _Tileset2D as Tileset2D } from "@deck.gl/geo-layers";
import { useCallback, useMemo, useRef } from "react";
import { useLayerStore } from "../../stores/layerStore";
import { useSpatialIdGroupStore } from "../../stores/spatialIdGroupStores";
import type { TileBinary } from "../../workers/kasaneWorkerProtocol";
import { createVoxelLayer } from "./kasaneSublayers";
import { createMergedQuery, fetchTileDataForLayer } from "./kasaneTileData";

class CenterFirstTileset extends Tileset2D {
  getTileIndices(opts: Parameters<Tileset2D["getTileIndices"]>[0]) {
    const indices = super.getTileIndices(opts);
    const { longitude, latitude } = opts.viewport as Partial<{
      longitude: number;
      latitude: number;
    }>;
    if (longitude === undefined || latitude === undefined) return indices;

    const latRad = (latitude * Math.PI) / 180;
    const xFraction = (longitude + 180) / 360;
    const yFraction =
      (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;

    const distanceFromCenter = (index: { x: number; y: number; z: number }) => {
      const n = 2 ** index.z;
      const dx = index.x + 0.5 - xFraction * n;
      const dy = index.y + 0.5 - yFraction * n;
      return dx * dx + dy * dy;
    };

    return indices.sort(
      (a, b) => distanceFromCenter(a) - distanceFromCenter(b),
    );
  }
}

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
        TilesetClass: CenterFirstTileset,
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
          ) as unknown as Promise<TileBinary>,

        renderSubLayers: (props) => {
          const tileData = props.data as TileBinary | null;
          if (!tileData || tileData.count === 0) return null;
          return createVoxelLayer(props.id, tileData, Boolean(props.pickable));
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
