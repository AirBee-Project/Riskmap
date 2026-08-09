import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../stores/layerStore";
import { createHeatmapColorScale } from "../../utils/color/heatmap";
import styles from "./LayerItem.module.scss";

/**
 * 0-100 の値と色の対応を示すカラーバー。
 * 地図の描画と同じヒートマップ関数からグラデーションを作るので、見た目が一致する。
 */

const scale = createHeatmapColorScale([COLOR_SCALE_MIN, COLOR_SCALE_MAX]);

/** グラデーションの分割数。多すぎても見た目は変わらないので 20 で刻む */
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
