import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../../stores/layerStore";
import { createHeatmapColorScale } from "../../../utils/color/heatmap";
import styles from "./LayerItem.module.scss";

const scale = createHeatmapColorScale([COLOR_SCALE_MIN, COLOR_SCALE_MAX]);

const STOPS = 20;

const gradient = `linear-gradient(to right, ${Array.from(
  { length: STOPS + 1 },
  (_, i) => {
    const value =
      COLOR_SCALE_MIN + ((COLOR_SCALE_MAX - COLOR_SCALE_MIN) * i) / STOPS;
    const c = scale(value);
    return `rgb(${c.r}, ${c.g}, ${c.b}) ${(i / STOPS) * 100}%`;
  },
).join(", ")})`;

const TICKS = Array.from({ length: 11 }, (_, i) => i * 10);

//リスク値を可視化するカラースケールバーのコンポーネント
export default function ColorScaleBar() {
  return (
    <div>
      <div className={styles.colorBarTicks}>
        {TICKS.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
      <div className={styles.colorBar} style={{ background: gradient }} />
    </div>
  );
}
