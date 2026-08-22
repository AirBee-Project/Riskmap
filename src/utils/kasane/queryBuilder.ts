import type {
  MergePolicyKind,
  QueryNode,
  TableDataType,
} from "../../api/kasane/types";
import {
  isEnumLayer,
  isPresenceLayer,
  type Layer,
} from "../../stores/layerStore";

export const MERGE_POLICY: MergePolicyKind = "max";

/** Presence は値を持たないため、merge の default は null でないと 400 になる */
export function mergeDefaultFor(
  valueType: TableDataType | undefined,
): number | null {
  return valueType === "Presence" ? null : 0;
}

const BUFFER_POLICY: MergePolicyKind = "max";

/** merge は型が混ざると 400 になる。Enum は mapValues で Int 化するので Int 扱い */
export function effectiveValueType(layer: Layer): TableDataType {
  return isEnumLayer(layer) ? "Int" : layer.table.data_type;
}

function wrapEnumMapping(input: QueryNode, layer: Layer): QueryNode {
  const entries = Object.entries(layer.enumScale.values);
  if (entries.length === 0) return input;
  return {
    type: "mapValues",
    input,
    output_type: "Int",
    mapping: entries.map(([from, to]) => ({ from, to })),
    default: 0,
  };
}

/** falloff は Presence に適用できない */
function wrapBuffer(input: QueryNode, layer: Layer): QueryNode {
  if (isPresenceLayer(layer)) return input;
  const z = layer.table.max_zoom_level;
  const { x, y, f } = layer.buffer;
  let node = input;
  if (x > 0) {
    node = {
      type: "falloffX",
      input: node,
      z,
      radius: x,
      policy: BUFFER_POLICY,
    };
  }
  if (y > 0) {
    node = {
      type: "falloffY",
      input: node,
      z,
      radius: y,
      policy: BUFFER_POLICY,
    };
  }
  if (f > 0) {
    node = {
      type: "falloffF",
      input: node,
      z,
      radius: f,
      policy: BUFFER_POLICY,
    };
  }
  return node;
}

export function buildLayerQuery(layer: Layer): QueryNode {
  const source: QueryNode = {
    type: "source",
    database: layer.table.database,
    table: layer.table.name,
  };
  const mapped = isEnumLayer(layer) ? wrapEnumMapping(source, layer) : source;
  return wrapBuffer(mapped, layer);
}

export function buildMergedQuery(layers: Layer[]): QueryNode | null {
  if (layers.length === 0) return null;
  const mergeDefault = mergeDefaultFor(mergedValueType(layers));
  return layers.map(buildLayerQuery).reduce((left, right) => ({
    type: "merge",
    left,
    right,
    default: mergeDefault,
    policy: MERGE_POLICY,
  }));
}

/** merge の外側に付ける。falloff は元の解像度のままで、返る件数だけ減る */
export function wrapZoomOut(query: QueryNode, z: number): QueryNode {
  return { type: "zoomOut", input: query, z, policy: MERGE_POLICY };
}

export function mergedValueType(layers: Layer[]): TableDataType | undefined {
  if (layers.length === 0) return undefined;
  const types = new Set(layers.map(effectiveValueType));
  return types.size === 1 ? [...types][0] : undefined;
}
