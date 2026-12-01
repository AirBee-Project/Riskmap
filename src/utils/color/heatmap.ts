import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../stores/layerStore";

/**
 * 値を色相 240°（青、小）〜0°（赤、大）の RGBA にする。
 * 重ねたときに小さい値が大きい値を隠さないよう、小さいほど透かす（不透明度 100〜255）。
 */
export function heatmapColor(value: number): [number, number, number, number] {
  const ratio = Math.max(
    0,
    Math.min(
      1,
      (value - COLOR_SCALE_MIN) / (COLOR_SCALE_MAX - COLOR_SCALE_MIN),
    ),
  );
  // 色相を 60° 刻みの区間で表す。0〜4 が赤〜青
  const sector = (1 - ratio) * 4;
  const rising = 1 - Math.abs((sector % 2) - 1);
  const [r, g, b] =
    sector < 1
      ? [1, rising, 0]
      : sector < 2
        ? [rising, 1, 0]
        : sector < 3
          ? [0, 1, rising]
          : [0, rising, 1];
  return [
    Math.round(r * 255),
    Math.round(g * 255),
    Math.round(b * 255),
    Math.round(100 + 155 * ratio),
  ];
}
