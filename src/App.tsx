import { DrawModeToolbar } from "./components/draw-mode-manager";
import { LayerPanel } from "./components/layer-manager";
import MapContainer from "./components/map/MapContainer";
import { TimePanel } from "./components/time-manager";

export default function App() {
  return (
    <div>
      {/* テーブルとクエリパネル */}
      <LayerPanel />

      {/* タイムバー */}
      <TimePanel />

      {/* 設定（常時収納） */}
      <div
        style={{
          position: "absolute",
          zIndex: 50,
          bottom: "6rem",
          right: "1rem",
        }}
      >
        <DrawModeToolbar collapsible />
      </div>

      {/* 地図部分 */}
      <MapContainer />
    </div>
  );
}
