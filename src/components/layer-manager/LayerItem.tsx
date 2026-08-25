import {
  IconChevronDown,
  IconChevronRight,
  IconLine,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { type RefObject, useRef, useState } from "react";
import {
  type BufferConfig,
  COLOR_SCALE_MAX,
  COLOR_SCALE_MIN,
  isEnumLayer,
  isNumericLayer,
  type Layer,
  useLayerStore,
} from "../../stores/layerStore";
import IconButton from "../feature-manager/common-ui/IconButton";
import ColorScaleBar from "./ColorScaleBar";
import styles from "./LayerItem.module.scss";

type LayerItemProps = {
  layer: Layer;
};

type BufferDraft = Record<keyof BufferConfig, string>;

function toNumber(text: string, fallback: number): number {
  if (text.trim() === "") return fallback;
  const n = Number(text);
  return Number.isNaN(n) ? fallback : n;
}

export default function LayerItem({ layer }: LayerItemProps) {
  const [expanded, setExpanded] = useState(false);
  const removeLayer = useLayerStore((s) => s.removeLayer);
  const updateLayer = useLayerStore((s) => s.updateLayer);
  const commitQuery = useLayerStore((s) => s.commitQuery);
  const incrementCacheRevision = useLayerStore((s) => s.incrementCacheRevision);

  const [buffer, setBuffer] = useState<BufferDraft>({
    x: String(layer.buffer.x),
    y: String(layer.buffer.y),
    f: String(layer.buffer.f),
  });
  const [min, setMin] = useState(String(layer.numericScale.min));
  const [max, setMax] = useState(String(layer.numericScale.max));
  const [enumValues, setEnumValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(layer.enumScale.values).map(([k, v]) => [k, String(v)]),
    ),
  );

  const title = layer.table.description || layer.table.name;

  const isDirty =
    toNumber(buffer.x, 0) !== layer.buffer.x ||
    toNumber(buffer.y, 0) !== layer.buffer.y ||
    toNumber(buffer.f, 0) !== layer.buffer.f ||
    toNumber(min, COLOR_SCALE_MIN) !== layer.numericScale.min ||
    toNumber(max, COLOR_SCALE_MAX) !== layer.numericScale.max ||
    Object.entries(enumValues).some(
      ([key, value]) => toNumber(value, 0) !== layer.enumScale.values[key],
    );

  const handleSave = () => {
    updateLayer(layer.id, {
      buffer: {
        x: toNumber(buffer.x, 0),
        y: toNumber(buffer.y, 0),
        f: toNumber(buffer.f, 0),
      },
      numericScale: {
        fn: layer.numericScale.fn,
        min: toNumber(min, COLOR_SCALE_MIN),
        max: toNumber(max, COLOR_SCALE_MAX),
      },
      enumScale: {
        values: Object.fromEntries(
          Object.entries(enumValues).map(([k, v]) => [k, toNumber(v, 0)]),
        ),
      },
    });
    commitQuery();
  };

  // merge で1本にまとめているのでキャッシュも一括で捨てる
  const handleClearCache = () => incrementCacheRevision();

  return (
    <div className={styles.item}>
      <div
        className={`${styles.header} ${expanded ? styles.headerExpanded : ""}`}
      >
        <span
          className={styles.title}
          title={`${layer.table.database} / ${layer.table.name}`}
        >
          {title}
        </span>
        <div className={styles.actions}>
          <IconButton
            onClick={handleClearCache}
            ariaLabel={`${title}のキャッシュをクリア`}
          >
            <IconRefresh stroke={2.4} />
          </IconButton>
          <IconButton
            onClick={() => removeLayer(layer.id)}
            ariaLabel={`${title}を削除`}
            variant="danger"
          >
            <IconTrash stroke={2.4} />
          </IconButton>
          <IconButton
            onClick={() => setExpanded((v) => !v)}
            ariaLabel={`${title}の設定を${expanded ? "折りたたむ" : "展開する"}`}
          >
            {expanded ? (
              <IconChevronDown stroke={2.4} />
            ) : (
              <IconChevronRight stroke={2.4} />
            )}
          </IconButton>
        </div>
      </div>

      {expanded && (
        <div className={styles.body}>
          <div className={styles.sectionLabel}>バッファ</div>
          <div className={styles.row}>
            {(["x", "y", "f"] as const).map((axis) => (
              <label key={axis} className={styles.field}>
                {axis.toUpperCase()}:
                <input
                  type="number"
                  min="0"
                  step="1"
                  className={styles.numberInput}
                  value={buffer[axis]}
                  onChange={(e) =>
                    setBuffer((b) => ({ ...b, [axis]: e.target.value }))
                  }
                />
              </label>
            ))}
          </div>

          <div className={styles.sectionLabel}>カラースケール</div>

          {isNumericLayer(layer) && (
            <NumericScaleEditor
              min={min}
              max={max}
              onMinChange={setMin}
              onMaxChange={setMax}
            />
          )}

          {isEnumLayer(layer) && (
            <EnumScaleEditor values={enumValues} onChange={setEnumValues} />
          )}

          {!isNumericLayer(layer) && !isEnumLayer(layer) && (
            <div className={styles.note}>
              {layer.table.data_type} 型にカラースケールはありません。
            </div>
          )}

          <button
            type="button"
            className={styles.saveButton}
            onClick={handleSave}
            disabled={!isDirty}
          >
            マップに反映
          </button>
        </div>
      )}
    </div>
  );
}

type NumericScaleEditorProps = {
  min: string;
  max: string;
  onMinChange: (value: string) => void;
  onMaxChange: (value: string) => void;
};

const clampScale = (v: number) =>
  Math.max(COLOR_SCALE_MIN, Math.min(COLOR_SCALE_MAX, v));

type ScaleHandleProps = {
  value: number;
  top: string;
  label: string;
  onChange: (value: string) => void;
  trackRef: RefObject<HTMLDivElement | null>;
};

function ScaleHandle({
  value,
  top,
  label,
  onChange,
  trackRef,
}: ScaleHandleProps) {
  const dragging = useRef(false);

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
        dragging.current = true;
        emit(e.clientX);
      }}
      onPointerMove={(e) => dragging.current && emit(e.clientX)}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        dragging.current = false;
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

function NumericScaleEditor({
  min,
  max,
  onMinChange,
  onMaxChange,
}: NumericScaleEditorProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const x1 = clampScale(toNumber(min, COLOR_SCALE_MIN));
  const x2 = clampScale(toNumber(max, COLOR_SCALE_MAX));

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
          <line x1={x1} y1={40} x2={x2} y2={0} />
        </svg>
        <ScaleHandle
          value={x1}
          top="100%"
          label="最小値"
          onChange={onMinChange}
          trackRef={trackRef}
        />
        <ScaleHandle
          value={x2}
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

type EnumScaleEditorProps = {
  values: Record<string, string>;
  onChange: (
    update: (prev: Record<string, string>) => Record<string, string>,
  ) => void;
};

function EnumScaleEditor({ values, onChange }: EnumScaleEditorProps) {
  const choices = Object.keys(values);

  return (
    <>
      <ColorScaleBar />
      <div className={styles.enumGrid}>
        {choices.map((choice) => (
          <label key={choice} className={styles.enumField}>
            <span className={styles.enumFieldLabel} title={choice}>
              {choice}
            </span>
            <input
              type="number"
              min={COLOR_SCALE_MIN}
              max={COLOR_SCALE_MAX}
              step="1"
              className={styles.numberInput}
              value={values[choice]}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, [choice]: e.target.value }))
              }
            />
          </label>
        ))}
      </div>
      {choices.length === 0 && (
        <div className={styles.note}>選択肢の情報が取得できませんでした。</div>
      )}
    </>
  );
}
