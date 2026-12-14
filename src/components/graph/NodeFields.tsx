import { useId } from "react";
import { findSidTable, SID_TABLES } from "../../api/sid/catalog";
import {
  AXES,
  FALLOFF_PATTERNS,
  MERGE_POLICIES,
  type SidNodeData,
} from "../../graph/model";
import { useGraphStore } from "../../graph/store";
import styles from "./SidNode.module.scss";

/** 入力の id を子に渡して、ラベルと結びつける */
const Field = ({
  label,
  children,
}: {
  label: string;
  children: (id: string) => React.ReactNode;
}) => {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
};

/** 展開したノードの中身。設定できる項目はノードの種類ごとに違う */
export function NodeFields({ id, sid }: { id: string; sid: SidNodeData }) {
  const updateNode = useGraphStore((s) => s.updateNode);

  const num = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    updateNode(id, { [key]: Number(e.target.value) } as Partial<SidNodeData>);
  const pick = (key: string) => (e: React.ChangeEvent<HTMLSelectElement>) =>
    updateNode(id, {
      [key]: e.target.value,
    } as unknown as Partial<SidNodeData>);

  const policyField = (policy: string) => (
    <Field label="まとめ方">
      {(fieldId) => (
        <select id={fieldId} value={policy} onChange={pick("policy")}>
          {MERGE_POLICIES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  const axisField = (axis: string) => (
    <Field label="軸">
      {(fieldId) => (
        <select id={fieldId} value={axis} onChange={pick("axis")}>
          {AXES.map((a) => (
            <option key={a} value={a}>
              {a.toUpperCase()}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  const zField = (z: number) => (
    <Field label="ズーム">
      {(fieldId) => (
        <input
          id={fieldId}
          type="number"
          min={0}
          max={30}
          value={z}
          onChange={num("z")}
        />
      )}
    </Field>
  );

  const numberField = (label: string, key: string, value: number) => (
    <Field label={label}>
      {(fieldId) => (
        <input id={fieldId} type="number" value={value} onChange={num(key)} />
      )}
    </Field>
  );

  switch (sid.kind) {
    case "source": {
      const table = findSidTable(sid.tableId);
      return (
        <>
          <Field label="ファイル">
            {(fieldId) => (
              <select
                id={fieldId}
                value={sid.tableId}
                onChange={pick("tableId")}
              >
                <option value="">未選択</option>
                {SID_TABLES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {table && (
            <div className={styles.description}>
              {table.description}（{table.valueType}）
            </div>
          )}
        </>
      );
    }

    case "zoomOut":
      return (
        <>
          {zField(sid.z)}
          {policyField(sid.policy)}
        </>
      );

    case "falloff":
      return (
        <>
          {axisField(sid.axis)}
          {zField(sid.z)}
          {numberField("半径", "radius", sid.radius)}
          <Field label="減り方">
            {(fieldId) => (
              <select
                id={fieldId}
                value={sid.pattern}
                onChange={pick("pattern")}
              >
                {FALLOFF_PATTERNS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="向き">
            {(fieldId) => (
              <select
                id={fieldId}
                value={sid.direction}
                onChange={pick("direction")}
              >
                <option value="both">両側</option>
                <option value="upper">大きい側</option>
                <option value="lower">小さい側</option>
              </select>
            )}
          </Field>
          {policyField(sid.policy)}
        </>
      );

    case "extrude":
      return (
        <>
          {axisField(sid.axis)}
          {zField(sid.z)}
          {numberField("始め", "start", sid.start)}
          {numberField("終わり", "end", sid.end)}
          {policyField(sid.policy)}
        </>
      );

    case "shift":
      return (
        <>
          {axisField(sid.axis)}
          {zField(sid.z)}
          {numberField("ずらす数", "index", sid.index)}
        </>
      );

    case "scale":
      return (
        <>
          {numberField("最小", "min", sid.min)}
          {numberField("最大", "max", sid.max)}
        </>
      );

    case "merge":
      return policyField(sid.policy);

    case "output":
      return (
        <div className={styles.description}>ここにつないだ結果を地図に描く</div>
      );
  }
}
