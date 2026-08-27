import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../../stores/layerStore";
import ColorScaleBar from "./ColorScaleBar";
import styles from "./LayerItem.module.scss";

type EnumScaleEditorProps = {
  values: Record<string, string>;
  onChange: (
    update: (previous: Record<string, string>) => Record<string, string>,
  ) => void;
};

/** Enum型レイヤーのカラースケール。選択肢ごとに色の位置を数値で指定する入力欄 */
export default function EnumScaleEditor({
  values,
  onChange,
}: EnumScaleEditorProps) {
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
                onChange((previous) => ({
                  ...previous,
                  [choice]: e.target.value,
                }))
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
