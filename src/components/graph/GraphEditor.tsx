import {
  Background,
  Controls,
  MiniMap,
  type NodeTypes,
  ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import { NODE_LABELS, type SidNodeKind } from "../../graph/model";
import { useGraphStore } from "../../graph/store";
import styles from "./GraphEditor.module.scss";
import { SidNode } from "./SidNode";

const nodeTypes: NodeTypes = { sid: SidNode };

/** 出力はグラフに1つだけなので、足せるのはそれ以外 */
const ADDABLE: SidNodeKind[] = [
  "source",
  "zoomOut",
  "falloff",
  "extrude",
  "shift",
  "scale",
  "merge",
];

export function GraphEditor() {
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const onNodesChange = useGraphStore((s) => s.onNodesChange);
  const onEdgesChange = useGraphStore((s) => s.onEdgesChange);
  const onConnect = useGraphStore((s) => s.onConnect);
  const addNode = useGraphStore((s) => s.addNode);
  const select = useGraphStore((s) => s.select);
  const error = useGraphStore((s) => s.error);

  const buttons = useMemo(
    () =>
      ADDABLE.map((kind) => (
        <button
          key={kind}
          type="button"
          className={styles.add}
          onClick={() => addNode(kind)}
        >
          ＋ {NODE_LABELS[kind]}
        </button>
      )),
    [addNode],
  );

  return (
    <div className={styles.editor}>
      <div className={styles.toolbar}>
        <span className={styles.label}>ノードを足す</span>
        {buttons}
      </div>
      {error && <div className={styles.error}>{error}</div>}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onPaneClick={() => select(null)}
        forceColorMode="dark"
        fitView
        minZoom={0.2}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={16} color="#262c3a" />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor="#39404f"
          maskColor="rgb(17 20 28 / 70%)"
        />
      </ReactFlow>
    </div>
  );
}
