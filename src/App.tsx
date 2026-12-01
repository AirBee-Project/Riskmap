import { LayerPanel } from "./components/layer-manager";
import MapContainer from "./components/map/MapContainer";

export default function App() {
  return (
    <div>
      {/* テーブルとクエリパネル */}
      <LayerPanel />

      {/* 地図部分 */}
      <MapContainer />
    </div>
  );
}
