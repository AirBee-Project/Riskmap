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

/** 配信しているデータがある新宿区。ズームはタイルを読む下限より少し寄せた値 */
const INITIAL_VIEW_STATE = {
  longitude: 139.7036,
  latitude: 35.6938,
  zoom: 17,
  pitch: 0,
  bearing: 0,
};

export default function MapContainer() {
  const [zoom, setZoom] = useState(INITIAL_VIEW_STATE.zoom);
  const { layers, zoomedOut } = useSidTileLayer(zoom);

  return (
    <>
      <DeckGL
        initialViewState={INITIAL_VIEW_STATE}
        onViewStateChange={({ viewState }) =>
          setZoom((viewState as MapViewState).zoom)
        }
        controller={true}
        useDevicePixels={false}
        style={{ width: "100vw", height: "100vh" }}
        layers={layers}
      >
        <MapGL mapStyle="https://basemaps.cartocdn.com/gl/positron-gl-style/style.json" />
      </DeckGL>
      <div className={styles.zoom}>
        ズーム {zoom.toFixed(1)}
        {zoomedOut && "（拡大すると表示）"}
      </div>
    </>
  );
}
