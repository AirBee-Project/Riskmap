import type { LayersList, MapViewState } from "@deck.gl/core";
import DeckGL from "@deck.gl/react";
import { useMemo } from "react";
import { Map as MapGL } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { useMapStore } from "../../stores/mapStore";
import { flushPendingPaints } from "../../tracing/tileTrace";
import { useAutoRotation } from "./hooks/useAutoRotation";
import { useGeoidHeight } from "./hooks/useGeoidHeight";
import { useVoxelIdClipboard } from "./hooks/useVoxelIdClipboard";
import { pickedVoxelInfo } from "./kasane/sublayers";
import { useKasaneTileLayer } from "./kasane/useKasaneTileLayer";
import { createPlateauLayer } from "./plateauLayer";

//ベースマップ
const BASE_MAP_STYLE =
  "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";

/** deck.gl と MapLibre の配線。副作用は隣のフックに切り出してある */
export default function MapContainer() {
  const viewState = useMapStore((state) => state.viewState);
  const setViewState = useMapStore((state) => state.setViewState);
  const geoidHeight = useMapStore((state) => state.geoidHeight);
  const pickable = useMapStore((state) => state.pickable);

  useGeoidHeight();
  useAutoRotation();
  const setHoveredVoxelId = useVoxelIdClipboard();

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
      useDevicePixels={false}
      style={{ width: "100vw", height: "100vh" }}
      layers={layers}
      onAfterRender={flushPendingPaints}
      onHover={(info) => {
        setHoveredVoxelId(
          pickable ? (pickedVoxelInfo(info)?.voxelId ?? null) : null,
        );
      }}
      getTooltip={(info) => {
        if (!pickable) return null;
        const picked = pickedVoxelInfo(info);
        if (!picked) return null;
        return picked.value !== undefined
          ? `${picked.voxelId} | ${picked.value}`
          : picked.voxelId;
      }}
    >
      <MapGL mapStyle={BASE_MAP_STYLE} />
    </DeckGL>
  );
}
