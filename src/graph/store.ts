import {
  addEdge,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type Node,
  type NodeChangeset,
} from "@xyflow/react";
import { create } from "zustand";
import { DEFAULT_SOURCE_IDS, SID_TABLES } from "../api/sid/catalog";
import {
  defaultNodeData,
  inputCount,
  type SidGraph,
  type SidNodeData,
  type SidNodeKind,
} from "./model";

/** React Flow のノードデータは `Record<string, unknown>` を満たす必要があるので包んである */
export type SidNodePayload = { sid: SidNodeData };
export type SidFlowNode = Node<SidNodePayload>;

/** 右から左へ流れる並び。列の x はデータの上流ほど大きい */
const COLUMN = {
  source: 1060,
  zoomOut: 880,
  falloffX: 700,
  falloffY: 520,
  merge: 360,
  extrude: 200,
  output: 40,
};

const node = (
  id: string,
  kind: SidNodeKind,
  x: number,
  y: number,
  patch?: Partial<SidNodeData>,
): SidFlowNode => ({
  id,
  type: "sid",
  position: { x, y },
  data: { sid: { ...defaultNodeData(kind), ...patch } as SidNodeData },
});

/** 初期のグラフ。各ファイルを falloff で広げてから重ね、高さを揃えて出す */
function initialGraph(): { nodes: SidFlowNode[]; edges: Edge[] } {
  const nodes: SidFlowNode[] = [
    node("output", "output", COLUMN.output, 110),
    node("extrude", "extrude", COLUMN.extrude, 110),
  ];
  const edges: Edge[] = [
    {
      id: "extrude-output",
      source: "extrude",
      target: "output",
      targetHandle: "in-0",
    },
  ];
  const connect = (source: string, target: string, handle = 0) =>
    edges.push({
      id: `${source}-${target}-${handle}`,
      source,
      target,
      targetHandle: `in-${handle}`,
    });

  // 各ファイルの枝を作り、できた枝を順に merge でまとめる
  const branches = DEFAULT_SOURCE_IDS.map((tableId, i) => {
    const y = i * 220;
    const ids = {
      source: `source-${i}`,
      zoomOut: `zoomOut-${i}`,
      falloffX: `falloffX-${i}`,
      falloffY: `falloffY-${i}`,
    };
    nodes.push(
      node(ids.source, "source", COLUMN.source, y, { tableId }),
      node(ids.zoomOut, "zoomOut", COLUMN.zoomOut, y),
      node(ids.falloffX, "falloff", COLUMN.falloffX, y, { axis: "x" }),
      node(ids.falloffY, "falloff", COLUMN.falloffY, y, { axis: "y" }),
    );
    connect(ids.source, ids.zoomOut);
    connect(ids.zoomOut, ids.falloffX);
    connect(ids.falloffX, ids.falloffY);
    return ids.falloffY;
  });

  const merged = branches.reduce((left, right, i) => {
    if (i === 0) return right;
    const id = `merge-${i}`;
    nodes.push(node(id, "merge", COLUMN.merge, (i - 1) * 220 + 110));
    connect(left, id, 0);
    connect(right, id, 1);
    return id;
  }, "");

  if (merged) connect(merged, "extrude");
  return { nodes, edges };
}

/** 評価に関わる部分だけを取り出す。位置や選択状態が変わっても結果は変わらない */
export function toSidGraph(nodes: SidFlowNode[], edges: Edge[]): SidGraph {
  const known = new Set(nodes.map((n) => n.id));
  return {
    nodes: nodes.map((n) => ({ id: n.id, data: n.data.sid })),
    edges: edges
      .filter((e) => known.has(e.source) && known.has(e.target))
      .map((e) => ({
        source: e.source,
        target: e.target,
        handle: Number(e.targetHandle?.replace("in-", "") ?? 0),
      })),
  };
}

type GraphState = {
  nodes: SidFlowNode[];
  edges: Edge[];
  selectedId: string | null;
  error: string | null;
  cacheRevision: number;

  onNodesChange: (changes: NodeChangeset<SidFlowNode>) => void;
  onEdgesChange: (changes: EdgeChangeset<Edge>) => void;
  onConnect: (connection: Connection) => void;
  addNode: (kind: SidNodeKind) => void;
  updateNode: (id: string, patch: Partial<SidNodeData>) => void;
  removeNode: (id: string) => void;
  select: (id: string | null) => void;
  setError: (error: string | null) => void;
  incrementCacheRevision: () => void;
};

export const useGraphStore = create<GraphState>((set) => ({
  ...initialGraph(),
  selectedId: null,
  error: null,
  cacheRevision: 0,

  onNodesChange: (changes) => set((s) => ({ nodes: changes.applyTo(s.nodes) })),
  onEdgesChange: (changes) => set((s) => ({ edges: changes.applyTo(s.edges) })),

  onConnect: (connection) =>
    set((s) => {
      // 1つの入力に複数つなぐと、どちらを使うか決まらない。後からつないだほうで置き換える
      const kept = s.edges.filter(
        (e) =>
          e.target !== connection.target ||
          e.targetHandle !== connection.targetHandle,
      );
      return { edges: addEdge(connection, kept) };
    }),

  addNode: (kind) =>
    set((s) => {
      const id = crypto.randomUUID();
      return {
        nodes: [
          ...s.nodes,
          {
            id,
            type: "sid",
            position: { x: 620, y: 480 },
            data: { sid: defaultNodeData(kind, SID_TABLES[0]?.id) },
          },
        ],
        selectedId: id,
      };
    }),

  updateNode: (id, patch) =>
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === id
          ? { ...n, data: { sid: { ...n.data.sid, ...patch } as SidNodeData } }
          : n,
      ),
    })),

  removeNode: (id) =>
    set((s) => ({
      // RiskMap 出力がないと描くものが決まらないので消さない
      nodes:
        s.nodes.find((n) => n.id === id)?.data.sid.kind === "output"
          ? s.nodes
          : s.nodes.filter((n) => n.id !== id),
      edges: s.edges.filter((e) => e.source !== id && e.target !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    })),

  select: (selectedId) => set({ selectedId }),
  setError: (error) => set({ error }),
  incrementCacheRevision: () =>
    set((s) => ({ cacheRevision: s.cacheRevision + 1 })),
}));

export { inputCount };
