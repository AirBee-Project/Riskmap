import type { LayersList, MapViewState } from "@deck.gl/core";
import DeckGL from "@deck.gl/react";
import { useEffect, useMemo, useRef } from "react";
import { Map as MapGL } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { useMapStore } from "../../stores/mapStore";
import { useSpatialIdGroupStore } from "../../stores/spatialIdGroupStores";
import { flushPendingPaints } from "../../tracing/tileTrace";
import { requestGeoidHeight } from "../../workers/geoidClient";
import { useKasaneTileLayer } from "./KasaneTileLayer";
import { pickedVoxelInfo } from "./kasaneSublayers";
import { createPlateauLayer } from "./plateauLayer";

export default function MapContainer() {
  const viewState = useMapStore((state) => state.viewState);
  const setViewState = useMapStore((state) => state.setViewState);
  const isAutoRotating = useMapStore((state) => state.isAutoRotating);
  const setGeoidHeight = useMapStore((state) => state.setGeoidHeight);
  const pickable = useSpatialIdGroupStore((state) => state.pickable);

  // ジオイド高の動的更新（専用Workerで計算し、メインスレッドをブロックしない）
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      requestGeoidHeight(viewState.latitude, viewState.longitude)
        .then((height) => {
          if (!cancelled) setGeoidHeight(height);
        })
        .catch(console.error);
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [viewState.latitude, viewState.longitude, setGeoidHeight]);

  // useRefを使用して再描画を防ぐ
  const hoveredVoxelIdRef = useRef<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const id = hoveredVoxelIdRef.current;
      if (e.ctrlKey && e.key === "c" && id) {
        navigator.clipboard
          .writeText(id)
          .then(() => {
            console.log("Copied to clipboard:", id);
          })
          .catch((err) => {
            console.error("Failed to copy to clipboard:", err);
          });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!isAutoRotating) return;

    let animationFrameId: number;
    let lastTime = performance.now();

    const rotate = (time: number) => {
      const deltaTime = time - lastTime;
      lastTime = time;

      // 回転度
      const degreesPerMs = 30 / 1000;
      const rotationAmount = deltaTime * degreesPerMs;

      const currentViewState = useMapStore.getState().viewState;
      setViewState({
        ...currentViewState,
        bearing: ((currentViewState.bearing || 0) + rotationAmount) % 360,
        transitionDuration: 0,
      });

      animationFrameId = requestAnimationFrame(rotate);
    };

    animationFrameId = requestAnimationFrame(rotate);

    return () => cancelAnimationFrame(animationFrameId);
  }, [isAutoRotating, setViewState]);

  const geoidHeight = useMapStore((state) => state.geoidHeight);

  const kasaneLayers = useKasaneTileLayer();
  const layers: LayersList = useMemo(
    () => [createPlateauLayer(geoidHeight), ...kasaneLayers],
    [kasaneLayers, geoidHeight],
  );

  return (
    <DeckGL
      viewState={viewState}
      onViewStateChange={(e) => setViewState(e.viewState as MapViewState)}
      controller={true}
      // 高DPI画面でも論理ピクセル基準で描画し、描画負荷を抑える
      useDevicePixels={false}
      style={{ width: "100vw", height: "100vh" }}
      layers={layers}
      onAfterRender={flushPendingPaints}
      onHover={(info) => {
        if (!pickable) {
          hoveredVoxelIdRef.current = null;
          return;
        }
        hoveredVoxelIdRef.current = pickedVoxelInfo(info)?.voxelId ?? null;
      }}
      getTooltip={(info) => {
        if (!pickable) return null;
        const picked = pickedVoxelInfo(info);
        if (!picked) return null;
        if (picked.value !== undefined) {
          return `${picked.voxelId} | ${picked.value}`;
        }
        return `${picked.voxelId}`;
      }}
    >
      <MapGL mapStyle="https://basemaps.cartocdn.com/gl/positron-gl-style/style.json" />
    </DeckGL>
  );
}
