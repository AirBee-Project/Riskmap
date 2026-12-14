import type { MapViewState } from "@deck.gl/core";
import DeckGL from "@deck.gl/react";
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useState } from "react";
import { Map as MapGL } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import styles from "./MapContainer.module.scss";
import { useSidTileLayer } from "./useSidTileLayer";

// maplibre-gl は Worker の URL を実行時に組み立てるので、Vite がそのファイルを見つけられず配信されない
setWorkerUrl(maplibreWorkerUrl);

/** サンプルデータがある東京駅周辺。ズームはタイルを読む下限より少し寄せた値 */
const INITIAL_VIEW_STATE = {
  longitude: 139.767,
  latitude: 35.681,
  zoom: 17,
  pitch: 0,
  bearing: 0,
};

export default function MapContainer() {
  const [zoom, setZoom] = useState(INITIAL_VIEW_STATE.zoom);
  const { layers } = useSidTileLayer();

  return (
    <>
      <DeckGL
        initialViewState={INITIAL_VIEW_STATE}
        onViewStateChange={({ viewState }) =>
          setZoom((viewState as MapViewState).zoom)
        }
        controller={true}
        useDevicePixels={false}
        style={{ width: "100%", height: "100%" }}
        layers={layers}
      >
        <MapGL mapStyle="https://basemaps.cartocdn.com/gl/positron-gl-style/style.json" />
      </DeckGL>
      <div className={styles.zoom}>
        ズーム {zoom.toFixed(1)}
      </div>
    </>
  );
}
