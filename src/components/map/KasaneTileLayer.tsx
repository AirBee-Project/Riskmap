import { TileLayer } from "@deck.gl/geo-layers";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLayerStore } from "../../stores/layerStore";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";
import { createScatterLayer } from "./kasaneSublayers";
import {
  createMergedQuery,
  createWorker,
  fetchTileDataForLayer,
} from "./kasaneTileData";

/** クエリを伴う取得は重いので、これより引くと取りに行かない */
const QUERY_MIN_ZOOM = 17;

/** 粗い1枚より細かい複数枚のほうがサーバーが速いので、1段細かいタイルで取る */
const QUERY_ZOOM_OFFSET = 1;

/**
 * レイヤー一覧を merge した1本のクエリを deck.gl の TileLayer へ変換するフック。
 * データ取得は kasaneTileData、サブレイヤー生成は kasaneSublayers に分離している。
 */
export function useKasaneTileLayer() {
  const layers = useLayerStore((s) => s.layers);
  const queryRevision = useLayerStore((s) => s.queryRevision);
  const cacheRevision = useLayerStore((s) => s.cacheRevision);
  const setLoading = useLayerStore((s) => s.setLoading);

  // 0 ⇔ 1 の境界でのみ Zustand に通知する。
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

  // 「変更を保存」やレイヤーの増減（queryRevision）のときだけクエリを組み直す。
  // 編集途中の入力でタイルを取り直さないための意図的な依存関係。
  // biome-ignore lint/correctness/useExhaustiveDependencies: queryRevision で明示的に確定させる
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
        minZoom: QUERY_MIN_ZOOM,
        maxZoom: merged.maxZoom,
        zoomOffset: QUERY_ZOOM_OFFSET,
        tileSize: 256,
        maxCacheSize: 48,
        maxRequests: 4, // サーバーのパンク（ERR_CONNECTION_REFUSED）を防ぐための同時リクエスト数制限

        refinementStrategy: "best-available",

        // 新しいタイルが画面に入るたびに呼ばれ、Kasaneからデータを取得する。
        getTileData: (tile) =>
          fetchTileDataForLayer(
            tile,
            merged,
            workerPool.current,
            incrementLoading,
            decrementLoading,
          ),

        // 返ってきた時空間IDはボクセルではなく点として描画する。
        renderSubLayers: (props) => {
          const tileData = props.data as VoxelGeometry[] | null;
          if (!tileData || tileData.length === 0) return null;
          return createScatterLayer(props.id, tileData);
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
