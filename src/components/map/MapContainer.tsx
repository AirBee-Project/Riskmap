import type { LayersList, MapViewState } from "@deck.gl/core";
import DeckGL from "@deck.gl/react";
import { Map as MapGL } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { useMapStore } from "../../stores/mapStore";
import { useAutoRotation } from "./hooks/useAutoRotation";
import { useVoxelIdClipboard } from "./hooks/useVoxelIdClipboard";
import { pickedVoxelInfo } from "./sid/sublayers";
import { useSidTileLayer } from "./sid/useSidTileLayer";

//ベースマップ
const BASE_MAP_STYLE =
  "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";

/** deck.gl と MapLibre の配線。副作用は隣のフックに切り出してある */
export default function MapContainer() {
  const viewState = useMapStore((state) => state.viewState);
  const setViewState = useMapStore((state) => state.setViewState);
  const pickable = useMapStore((state) => state.pickable);

  useAutoRotation();
  const setHoveredVoxelId = useVoxelIdClipboard();

  const layers: LayersList = useSidTileLayer();

  return (
    <DeckGL
      viewState={viewState}
      onViewStateChange={(e) => setViewState(e.viewState as MapViewState)}
      controller={true}
      useDevicePixels={false}
      style={{ width: "100vw", height: "100vh" }}
      layers={layers}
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
