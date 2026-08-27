import styles from "./LayerItem.module.scss";
import type { FalloffDraft } from "./layerDraft";

type FalloffEditorProps = {
  value: FalloffDraft;
  onChange: (update: (previous: FalloffDraft) => FalloffDraft) => void;
};

const AXES = ["x", "y", "f"] as const;

/** falloffのマスの数の入力欄 */
export default function FalloffEditor({ value, onChange }: FalloffEditorProps) {
  return (
    <div className={styles.row}>
      {AXES.map((axis) => (
        <label key={axis} className={styles.field}>
          {axis.toUpperCase()}:
          <input
            type="number"
            min="0"
            step="1"
            className={styles.numberInput}
            value={value[axis]}
            onChange={(event) =>
              onChange((previous) => ({
                ...previous,
                [axis]: event.target.value,
              }))
            }
          />
        </label>
      ))}
    </div>
  );
}
