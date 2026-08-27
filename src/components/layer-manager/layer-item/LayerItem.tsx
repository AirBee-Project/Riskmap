import { useState } from "react";
import {
  COLOR_SCALE_MAX,
  COLOR_SCALE_MIN,
  isEnumLayer,
  isIntLayer,
  type Layer,
  useLayerStore,
} from "../../../stores/layerStore";
import EnumScaleEditor from "./EnumScaleEditor";
import FalloffEditor from "./FalloffEditor";
import IntScaleEditor from "./IntScaleEditor";
import styles from "./LayerItem.module.scss";
import LayerItemHeader from "./LayerItemHeader";
import { type FalloffDraft, toNumber } from "./layerDraft";

type LayerItemProps = {
  layer: Layer;
};

/**
 * テーブル一個分のレイヤー。編集内容はここに下書きとして溜め、「マップに反映」でストアに送信
 */
export default function LayerItem({ layer }: LayerItemProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const removeLayer = useLayerStore((s) => s.removeLayer);
  const updateLayer = useLayerStore((s) => s.updateLayer);
  const commitQuery = useLayerStore((s) => s.commitQuery);
  const incrementCacheRevision = useLayerStore((s) => s.incrementCacheRevision);

  const [falloff, setFalloff] = useState<FalloffDraft>({
    x: String(layer.falloff.x),
    y: String(layer.falloff.y),
    f: String(layer.falloff.f),
  });
  const [min, setMin] = useState(String(layer.intScale.min));
  const [max, setMax] = useState(String(layer.intScale.max));
  const [enumValues, setEnumValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(layer.enumScale.values).map(([k, v]) => [k, String(v)]),
    ),
  );

  const title = layer.table.description || layer.table.name;

  //変更が入ったかどうかの判定
  const isDirty =
    toNumber(falloff.x, 0) !== layer.falloff.x ||
    toNumber(falloff.y, 0) !== layer.falloff.y ||
    toNumber(falloff.f, 0) !== layer.falloff.f ||
    toNumber(min, COLOR_SCALE_MIN) !== layer.intScale.min ||
    toNumber(max, COLOR_SCALE_MAX) !== layer.intScale.max ||
    Object.entries(enumValues).some(
      ([key, value]) => toNumber(value, 0) !== layer.enumScale.values[key],
    );

  // レイヤーの設定をストアに反映する
  const handleSave = () => {
    updateLayer(layer.id, {
      falloff: {
        x: toNumber(falloff.x, 0),
        y: toNumber(falloff.y, 0),
        f: toNumber(falloff.f, 0),
      },
      intScale: {
        fn: layer.intScale.fn,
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
      <LayerItemHeader
        title={title}
        tooltip={`${layer.table.database} / ${layer.table.name}`}
        isExpanded={isExpanded}
        onToggleExpand={() => setIsExpanded((v) => !v)}
        onClearCache={handleClearCache}
        onRemove={() => removeLayer(layer.id)}
      />

      {isExpanded && (
        <div className={styles.body}>
          <div className={styles.sectionLabel}>バッファ</div>
          <FalloffEditor value={falloff} onChange={setFalloff} />

          <div className={styles.sectionLabel}>カラースケール</div>

          {isIntLayer(layer) && (
            <IntScaleEditor
              min={min}
              max={max}
              onMinChange={setMin}
              onMaxChange={setMax}
            />
          )}

          {isEnumLayer(layer) && (
            <EnumScaleEditor values={enumValues} onChange={setEnumValues} />
          )}

          {!isIntLayer(layer) && !isEnumLayer(layer) && (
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
