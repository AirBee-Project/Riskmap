import { TileLayer, _Tileset2D as Tileset2D } from "@deck.gl/geo-layers";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLayerStore } from "../../../stores/layerStore";
import { useMapStore } from "../../../stores/mapStore";
import { useTimeStore } from "../../../stores/timeStore";
import type { TileBinary } from "../../../workers/kasaneWorkerProtocol";
import { createMergedQueries, type MergedQuery } from "./mergedQuery";
import { probeTimeRange } from "./probeTimeRange";
import { createVoxelLayer, timeFilterRange } from "./sublayers";
import { fetchTileDataForLayer } from "./tileData";
import { type TimeWindow, windowAt, windowOfIndex } from "./timeWindow";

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

/** 再生中はズーム操作の途中経過を拾わない。窓の切り替えに帯域を残す */
const PLAYING_DEBOUNCE_MS = 250;

/** 表示中の窓。取得を最優先する */
const ACTIVE_MAX_REQUESTS = 20;

/** 先読み用の窓。表示中のタイル取得を圧迫しない範囲に絞る */
const PREFETCH_MAX_REQUESTS = 4;

export function useKasaneTileLayer() {
  const layers = useLayerStore((s) => s.layers);
  const queryRevision = useLayerStore((s) => s.queryRevision);
  const cacheRevision = useLayerStore((s) => s.cacheRevision);
  const setLoading = useLayerStore((s) => s.setLoading);
  const pickable = useMapStore((s) => s.pickable);
  const currentTime = useTimeStore((s) => s.currentTime);
  const isPlaying = useTimeStore((s) => s.isPlaying);
  const setTimeRange = useTimeStore((s) => s.setTimeRange);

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
  const groups = useMemo(
    () => createMergedQueries(useLayerStore.getState().layers),
    [queryRevision],
  );

  // 時間テーブルを載せたら、実データの範囲をタイムバーへ反映する
  useEffect(() => {
    const sources = new Map(
      groups
        .flatMap((g) => g.sources)
        .map((s) => [`${s.database}/${s.table}`, s]),
    );
    if (sources.size === 0) return;

    const controller = new AbortController();
    Promise.all(
      [...sources.values()].map((s) =>
        probeTimeRange(s, controller.signal).catch(() => null),
      ),
    ).then((ranges) => {
      const found = ranges.filter((r) => r !== null);
      if (controller.signal.aborted || found.length === 0) return;
      setTimeRange(
        Math.min(...found.map((r) => r.start)),
        Math.max(...found.map((r) => r.end)),
      );
    });
    return () => controller.abort();
  }, [groups, setTimeRange]);

  // 現在の窓と次の窓。2枚を常に持ち、境界での取り直しを表示中の裏で済ませる
  const currentWindowIndex = windowAt(currentTime).index;
  const slotWindows = useMemo((): [TimeWindow, TimeWindow] => {
    const even = windowOfIndex(
      currentWindowIndex % 2 === 0
        ? currentWindowIndex
        : currentWindowIndex + 1,
    );
    const odd = windowOfIndex(
      currentWindowIndex % 2 === 0
        ? currentWindowIndex + 1
        : currentWindowIndex,
    );
    return [even, odd];
  }, [currentWindowIndex]);

  const buildLayer = useCallback(
    (merged: MergedQuery, slot: number, timeWindow: TimeWindow | null) => {
      const isActive =
        timeWindow === null || windowAt(currentTime).index === timeWindow.index;

      return new TileLayer<TileBinary>({
        // id が変わるとタイルキャッシュも捨てられる = キャッシュクリアの実体
        id: `kasane-merged-tile-layer-${merged.key}-${cacheRevision}-s${slot}`,
        data: null,
        maxZoom: merged.maxZoom,
        zoomOffset: QUERY_ZOOM_OFFSET,
        zRange: Z_RANGE,
        //タイルの大きさ
        tileSize: 256 * 2,
        TilesetClass: CenterFirstTileset,
        maxCacheByteSize: MAX_CACHE_BYTES,
        // 表示中の窓を優先し、先読みが描画中のタイル取得を止めないようにする
        maxRequests: isActive ? ACTIVE_MAX_REQUESTS : PREFETCH_MAX_REQUESTS,
        pickable,

        refinementStrategy: "no-overlap",
        debounceTime: isPlaying ? PLAYING_DEBOUNCE_MS : TILE_DEBOUNCE_MS,

        getTileData: (tile) =>
          fetchTileDataForLayer(
            tile,
            merged,
            timeWindow,
            incrementLoading,
            decrementLoading,
          ),

        renderSubLayers: (props) => {
          const tileData = props.data as TileBinary | null;
          if (!tileData || tileData.count === 0) return null;
          // 現在時刻を含む窓だけ描く。両方描くと境界をまたぐボクセルが二重になる
          if (!isActive) return null;
          return createVoxelLayer(
            props.id,
            tileData,
            Boolean(props.pickable),
            timeWindow ? timeFilterRange(currentTime - timeWindow.start) : null,
          );
        },

        updateTriggers: {
          // 窓が変わったタイルだけ取り直す。もう一方のスロットは表示を続ける
          getTileData: [merged.key, cacheRevision, timeWindow?.index ?? -1],
          // 関数プロップの差し替えは無視されるため、時刻の変化を明示する
          renderSubLayers: timeWindow ? currentTime : 0,
        },
      });
    },
    [
      cacheRevision,
      pickable,
      currentTime,
      isPlaying,
      incrementLoading,
      decrementLoading,
    ],
  );

  return useMemo(() => {
    if (layers.length === 0) return [];
    const activeIndex = windowAt(currentTime).index;
    return groups.flatMap((merged) => {
      if (!merged.isTemporal) return [buildLayer(merged, 0, null)];
      // 停止中は先読みしない。全国規模のデータでは1窓ぶんの取得自体が重い
      return slotWindows
        .map((w, slot) => ({ w, slot }))
        .filter(({ w }) => isPlaying || w.index === activeIndex)
        .map(({ w, slot }) => buildLayer(merged, slot, w));
    });
  }, [groups, layers.length, buildLayer, slotWindows, isPlaying, currentTime]);
}
