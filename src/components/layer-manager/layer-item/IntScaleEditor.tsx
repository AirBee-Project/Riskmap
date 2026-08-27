import { IconLine } from "@tabler/icons-react";
import { type RefObject, useRef } from "react";
import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../../stores/layerStore";
import ColorScaleBar from "./ColorScaleBar";
import styles from "./LayerItem.module.scss";
import { clampScale, toNumber } from "./layerDraft";

type ScaleHandleProps = {
  value: number;
  top: string;
  label: string;
  onChange: (value: string) => void;
  trackRef: RefObject<HTMLDivElement | null>;
};

/** グラフ上でドラッグして最小値・最大値を決めるつまみ */
function ScaleHandle({
  value,
  top,
  label,
  onChange,
  trackRef,
}: ScaleHandleProps) {
  const isDragging = useRef(false);

  const emit = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const span = COLOR_SCALE_MAX - COLOR_SCALE_MIN;
    onChange(String(Math.round(clampScale(COLOR_SCALE_MIN + ratio * span))));
  };

  return (
    <div
      className={styles.graphHandle}
      style={{ left: `${value}%`, top }}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={COLOR_SCALE_MIN}
      aria-valuemax={COLOR_SCALE_MAX}
      aria-valuenow={value}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        isDragging.current = true;
        emit(e.clientX);
      }}
      onPointerMove={(e) => isDragging.current && emit(e.clientX)}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        isDragging.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const step = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1);
        onChange(String(clampScale(value + step)));
      }}
    />
  );
}

type IntScaleEditorProps = {
  min: string;
  max: string;
  onMinChange: (value: string) => void;
  onMaxChange: (value: string) => void;
};

/** 数値型レイヤーのカラースケール。数値入力とグラフのつまみが同じ値を指す */
export default function IntScaleEditor({
  min,
  max,
  onMinChange,
  onMaxChange,
}: IntScaleEditorProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const minPercent = clampScale(toNumber(min, COLOR_SCALE_MIN));
  const maxPercent = clampScale(toNumber(max, COLOR_SCALE_MAX));

  return (
    <>
      <div className={styles.row}>
        <span className={styles.field}>
          関数
          <IconLine size={14} />
        </span>
        <select className={styles.select} value="linear" onChange={() => {}}>
          <option value="linear">直線</option>
        </select>
        <label className={styles.field}>
          最小値
          <input
            type="number"
            className={styles.numberInput}
            value={min}
            onChange={(e) => onMinChange(e.target.value)}
          />
        </label>
        <label className={styles.field}>
          最大値
          <input
            type="number"
            className={styles.numberInput}
            value={max}
            onChange={(e) => onMaxChange(e.target.value)}
          />
        </label>
      </div>

      <div className={styles.graph} ref={trackRef}>
        <svg
          className={styles.graphLine}
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          role="img"
          aria-label={`カラースケールの直線 (最小値 ${min}, 最大値 ${max})`}
        >
          <line x1={minPercent} y1={40} x2={maxPercent} y2={0} />
        </svg>
        <ScaleHandle
          value={minPercent}
          top="100%"
          label="最小値"
          onChange={onMinChange}
          trackRef={trackRef}
        />
        <ScaleHandle
          value={maxPercent}
          top="0"
          label="最大値"
          onChange={onMaxChange}
          trackRef={trackRef}
        />
      </div>

      <ColorScaleBar />
    </>
  );
}
