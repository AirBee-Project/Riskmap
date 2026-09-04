import { type QueryBuilder, query } from "@airbee-project/kasane-client";
import type {
  MergePolicyKind,
  QueryNode,
  TableDataType,
} from "../../api/kasane/types";
import {
  COLOR_SCALE_MAX,
  COLOR_SCALE_MIN,
  isEnumLayer,
  isIntLayer,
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

const FALLOFF_POLICY: MergePolicyKind = "max";

/** falloff の基準ズーム。*/
export const FALLOFF_Z = 23;

/** extrude で高さを揃えるか */
export const RISK_HEIGHT_ENABLED: boolean = true;

/** extrude の基準ズーム*/
export const RISK_HEIGHT_Z = 23;

/** extrude で積み重ねるマスの個数 */
export const RISK_HEIGHT_COUNT = 20;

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
function wrapFalloff(input: QueryNode, layer: Layer, z: number): QueryNode {
  if (isPresenceLayer(layer)) return input;
  const { x, y, f } = layer.falloff;
  let node = input;
  if (x > 0) {
    node = {
      type: "falloffX",
      input: node,
      z,
      radius: x,
      policy: FALLOFF_POLICY,
    };
  }
  if (y > 0) {
    node = {
      type: "falloffY",
      input: node,
      z,
      radius: y,
      policy: FALLOFF_POLICY,
    };
  }
  if (f > 0) {
    node = {
      type: "falloffF",
      input: node,
      z,
      radius: f,
      policy: FALLOFF_POLICY,
    };
  }
  return node;
}

function mathValues(
  input: QueryNode,
  operator: "add" | "multiply",
  operand: number,
): QueryNode {
  return { type: "mathValues", input, operator, operand };
}

function wrapIntScale(input: QueryNode, layer: Layer): QueryNode {
  if (!isIntLayer(layer)) return input;

  const { min, max } = layer.intScale;
  if (min === COLOR_SCALE_MIN && max === COLOR_SCALE_MAX) return input;

  const gain = (max - min) / (COLOR_SCALE_MAX - COLOR_SCALE_MIN);
  let node = input;
  if (gain !== 1) node = mathValues(node, "multiply", gain);
  if (min !== 0) node = mathValues(node, "add", min);
  return node;
}

const BUILDING_TABLE_PREFIX = "bldg_";

function isBuildingLayer(layer: Layer): boolean {
  return layer.table.name.startsWith(BUILDING_TABLE_PREFIX);
}

function subtractSource(withFalloff: QueryNode, source: QueryNode): QueryNode {
  return { type: "difference", left: withFalloff, right: source };
}

export function buildLayerQuery(layer: Layer, outputZoom?: number): QueryNode {
  const source: QueryNode = {
    type: "source",
    database: layer.table.database,
    table: layer.table.name,
  };
  const mapped = isEnumLayer(layer) ? wrapEnumMapping(source, layer) : source;
  const zoomed =
    outputZoom === undefined ? mapped : wrapZoomOut(mapped, outputZoom);
  const withFalloff = wrapFalloff(zoomed, layer, FALLOFF_Z);
  const shell = isBuildingLayer(layer)
    ? subtractSource(withFalloff, zoomed)
    : withFalloff;
  return wrapIntScale(shell, layer);
}

export function buildMergedQuery(
  layers: Layer[],
  outputZoom?: number,
): QueryNode | null {
  if (layers.length === 0) return null;
  const mergeDefault = mergeDefaultFor(mergedValueType(layers));
  const merged = layers
    .map((layer) => buildLayerQuery(layer, outputZoom))
    .reduce((left, right) => ({
      type: "merge",
      left,
      right,
      default: mergeDefault,
      policy: MERGE_POLICY,
    }));
  if (outputZoom === undefined || !RISK_HEIGHT_ENABLED) return merged;
  return {
    type: "extrudeF",
    input: merged,
    z: RISK_HEIGHT_Z,
    start: 0,
    end: RISK_HEIGHT_COUNT - 1,
    policy: MERGE_POLICY,
  };
}

export function wrapZoomOut(query: QueryNode, z: number): QueryNode {
  return { type: "zoomOut", input: query, z, policy: MERGE_POLICY };
}

export function mergedValueType(layers: Layer[]): TableDataType | undefined {
  if (layers.length === 0) return undefined;
  const types = new Set(layers.map(effectiveValueType));
  return types.size === 1 ? [...types][0] : undefined;
}

export function astToQueryBuilder(node: QueryNode): QueryBuilder {
  switch (node.type) {
    case "source":
      return query.source(node.database, node.table);
    case "zoomOut":
      return astToQueryBuilder(node.input).zoomOut(node.z, node.policy);
    case "mapValues":
      return astToQueryBuilder(node.input).mapValues({
        outputType: node.output_type,
        mapping: node.mapping,
        defaultValue: node.default,
      });
    case "falloffX":
      return astToQueryBuilder(node.input).falloffX(node.z, node.radius, {
        policy: node.policy,
      });
    case "falloffY":
      return astToQueryBuilder(node.input).falloffY(node.z, node.radius, {
        policy: node.policy,
      });
    case "falloffF":
      return astToQueryBuilder(node.input).falloffF(node.z, node.radius, {
        policy: node.policy,
      });
    case "difference":
      return astToQueryBuilder(node.left).difference(
        astToQueryBuilder(node.right),
      );
    case "intersection":
      return astToQueryBuilder(node.left).intersection(
        astToQueryBuilder(node.right),
      );
    case "mathValues": {
      const parent = astToQueryBuilder(node.input);
      if (node.operator === "add") return parent.add(node.operand);
      if (node.operator === "subtract") return parent.subtract(node.operand);
      if (node.operator === "multiply") return parent.multiply(node.operand);
      if (node.operator === "divide") return parent.divide(node.operand);
      return parent;
    }
    case "merge":
      return astToQueryBuilder(node.left).merge(astToQueryBuilder(node.right), {
        defaultValue: node.default ?? undefined,
        policy: node.policy,
      });
    case "extrudeX":
      return astToQueryBuilder(node.input).extrudeX(
        node.z,
        node.start,
        node.end,
        node.policy,
      );
    case "extrudeY":
      return astToQueryBuilder(node.input).extrudeY(
        node.z,
        node.start,
        node.end,
        node.policy,
      );
    case "extrudeF":
      return astToQueryBuilder(node.input).extrudeF(
        node.z,
        node.start,
        node.end,
        node.policy,
      );
    case "shiftX":
      return astToQueryBuilder(node.input).shiftX(node.z, node.index);
    case "shiftY":
      return astToQueryBuilder(node.input).shiftY(node.z, node.index);
    case "shiftF":
      return astToQueryBuilder(node.input).shiftF(node.z, node.index);
    default:
      throw new Error(`Unsupported query node type: ${node.type}`);
  }
}
