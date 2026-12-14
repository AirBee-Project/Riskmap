import type {
  FalloffPattern,
  MergePolicy,
} from "@airbee-project/spatial-id/query";

export type Axis = "x" | "y" | "f";

/** falloff を広げる向き。ライブラリの `options.direction` を省くと両側に広がる */
export type FalloffDirection = "both" | "upper" | "lower";

export const MERGE_POLICIES: readonly MergePolicy[] = [
  "max",
  "min",
  "sum",
  "average",
  "saturatingSub",
  "overwrite",
  "keepExisting",
];

export const FALLOFF_PATTERNS: readonly FalloffPattern[] = [
  "linear",
  "quadraticIn",
  "quadraticOut",
];

export const AXES: readonly Axis[] = ["x", "y", "f"];

/** 値の色付けが前提にしている範囲。スケール変換ノードはこの範囲へ写す */
export const COLOR_SCALE_MIN = 0;
export const COLOR_SCALE_MAX = 100;

export type SidNodeData =
  | { kind: "source"; tableId: string }
  | { kind: "zoomOut"; z: number; policy: MergePolicy }
  | {
      kind: "falloff";
      axis: Axis;
      z: number;
      radius: number;
      policy: MergePolicy;
      pattern: FalloffPattern;
      direction: FalloffDirection;
    }
  | {
      kind: "extrude";
      axis: Axis;
      z: number;
      start: number;
      end: number;
      policy: MergePolicy;
    }
  | { kind: "shift"; axis: Axis; z: number; index: number }
  | { kind: "scale"; min: number; max: number }
  | { kind: "merge"; policy: MergePolicy }
  | { kind: "output" };

export type SidNodeKind = SidNodeData["kind"];

export type SidGraph = {
  nodes: { id: string; data: SidNodeData }[];
  /** `source` から `target` の `handle` 番目の入力へ値が流れる */
  edges: { source: string; target: string; handle: number }[];
};

/** 入力の数。`merge` だけが二項で、`source` は始点なので入力を取らない */
export function inputCount(kind: SidNodeKind): number {
  if (kind === "source") return 0;
  if (kind === "merge") return 2;
  return 1;
}

export const NODE_LABELS: Record<SidNodeKind, string> = {
  source: "元データ",
  zoomOut: "粗くする",
  falloff: "falloff",
  extrude: "押し出し",
  shift: "ずらす",
  scale: "数値 ← 値",
  merge: "重ねる",
  output: "RiskMap",
};

export function defaultNodeData(
  kind: SidNodeKind,
  tableId?: string,
): SidNodeData {
  switch (kind) {
    case "source":
      return { kind, tableId: tableId ?? "" };
    case "zoomOut":
      return { kind, z: 25, policy: "max" };
    case "falloff":
      return {
        kind,
        axis: "x",
        z: 23,
        radius: 5,
        policy: "max",
        pattern: "linear",
        direction: "both",
      };
    case "extrude":
      return { kind, axis: "f", z: 23, start: 0, end: 19, policy: "max" };
    case "shift":
      return { kind, axis: "x", z: 23, index: 0 };
    case "scale":
      return { kind, min: COLOR_SCALE_MIN, max: COLOR_SCALE_MAX };
    case "merge":
      return { kind, policy: "max" };
    case "output":
      return { kind };
  }
}
