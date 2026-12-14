import { Handle, type NodeProps, Position } from "@xyflow/react";
import { findSidTable } from "../../api/sid/catalog";
import { NODE_LABELS, type SidNodeData } from "../../graph/model";
import { inputCount, type SidFlowNode, useGraphStore } from "../../graph/store";
import { NodeFields } from "./NodeFields";
import styles from "./SidNode.module.scss";

/** 折りたたんでいるときに出す、設定の要約 */
function summary(sid: SidNodeData): string {
  switch (sid.kind) {
    case "source":
      return findSidTable(sid.tableId)?.name ?? "未選択";
    case "zoomOut":
      return `z${sid.z} / ${sid.policy}`;
    case "falloff":
      return `z${sid.z} / 半径${sid.radius} / ${sid.pattern} / ${sid.policy}`;
    case "extrude":
      return `z${sid.z} / ${sid.start}〜${sid.end} / ${sid.policy}`;
    case "shift":
      return `z${sid.z} / ${sid.index > 0 ? `+${sid.index}` : sid.index}`;
    case "scale":
      return `${sid.min}〜${sid.max}`;
    case "merge":
      return sid.policy;
    case "output":
      return "地図に出す";
  }
}

function shapeOf(kind: SidNodeData["kind"]): string {
  if (kind === "source") return styles.source;
  if (kind === "merge") return styles.binary;
  if (kind === "output") return styles.output;
  return "";
}

export function SidNode({ id, data, selected }: NodeProps<SidFlowNode>) {
  const { sid } = data;
  const removeNode = useGraphStore((s) => s.removeNode);
  const select = useGraphStore((s) => s.select);
  const expanded = useGraphStore((s) => s.selectedId === id);

  const inputs = Array.from(
    { length: inputCount(sid.kind) },
    (_, i) => `in-${i}`,
  );

  return (
    <div
      className={`${styles.node} ${shapeOf(sid.kind)} ${selected ? styles.selected : ""}`}
    >
      {/* データは右から左へ流れるので、入力が右・出力が左 */}
      {inputs.map((handleId, i) => (
        <Handle
          key={handleId}
          id={handleId}
          type="target"
          position={Position.Right}
          className={styles.handle}
          style={{ top: inputs.length === 1 ? "50%" : `${35 + i * 30}%` }}
        />
      ))}
      {sid.kind !== "output" && (
        <Handle
          type="source"
          position={Position.Left}
          className={styles.handle}
        />
      )}

      <div className={styles.header}>
        <button
          type="button"
          className={styles.title}
          onClick={() => select(expanded ? null : id)}
        >
          {NODE_LABELS[sid.kind]}
          {"axis" in sid && (
            <span className={styles.axis}>{sid.axis.toUpperCase()}</span>
          )}
        </button>
        {sid.kind !== "output" && (
          <button
            type="button"
            className={styles.remove}
            onClick={() => removeNode(id)}
            title="削除"
          >
            ×
          </button>
        )}
      </div>

      {expanded ? (
        <div className={styles.body}>
          <NodeFields id={id} sid={sid} />
        </div>
      ) : (
        <div className={styles.summary}>{summary(sid)}</div>
      )}
    </div>
  );
}
