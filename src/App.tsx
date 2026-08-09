import { DrawModeToolbar } from "./components/draw-mode-manager";
import { LayerPanel } from "./components/layer-manager";
import MapContainer from "./components/map/MapContainer";
import { TimePanel } from "./components/time-manager";

export default function App() {
  return (
    <div>
      {/* 左パネル: レイヤーの追加とクエリ編集 */}
      <LayerPanel />

      {/* timebar */}
      <TimePanel />

      {/* 表示設定は歯車に収納する */}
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

      {/* map */}
      <MapContainer />
    </div>
  );
}
