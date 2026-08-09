import type {
  MergePolicyKind,
  QueryNode,
  TableDataType,
} from "../../api/kasane/types";
import { isEnumLayer, type Layer } from "../../stores/layerStore";

/**
 * レイヤー設定から kasane の QueryNode を組み立てる。
 *
 * 1レイヤーぶんの式は次の順で積む:
 *   source → (Enum なら mapValues で数値化) → バッファ (falloffLinearX/Y/F)
 * 複数レイヤーは merge で左畳み込みして1本の式にする。
 */

/** 複数レイヤーを重ね合わせるときの集約規則 */
export const MERGE_POLICY: MergePolicyKind = "max";

/** merge で片側にしか値が無いセルに使う既定値 */
export const MERGE_DEFAULT = 0;

/** バッファ（falloffLinear）内で値が重なったときの集約規則 */
const BUFFER_POLICY: MergePolicyKind = "max";

/**
 * merge は型が混ざると 400 になるため、レイヤーの出力型を揃える必要がある。
 * Enum は mapValues で Int 化するので、実効型は Int になる。
 */
export function effectiveValueType(layer: Layer): TableDataType {
  return isEnumLayer(layer) ? "Int" : layer.table.data_type;
}

/** Enum の選択肢 → 数値の対応表を mapValues ノードにする */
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

/** XYF のバッファ半径を falloffLinear ノードとして積む */
function wrapBuffer(input: QueryNode, layer: Layer): QueryNode {
  const z = layer.table.max_zoom_level;
  const { x, y, f } = layer.buffer;
  let node = input;
  if (x > 0) {
    node = {
      type: "falloffLinearX",
      input: node,
      z,
      radius: x,
      policy: BUFFER_POLICY,
    };
  }
  if (y > 0) {
    node = {
      type: "falloffLinearY",
      input: node,
      z,
      radius: y,
      policy: BUFFER_POLICY,
    };
  }
  if (f > 0) {
    node = {
      type: "falloffLinearF",
      input: node,
      z,
      radius: f,
      policy: BUFFER_POLICY,
    };
  }
  return node;
}

/** 1レイヤーぶんのクエリ式を組み立てる */
export function buildLayerQuery(layer: Layer): QueryNode {
  const source: QueryNode = {
    type: "source",
    database: layer.table.database,
    table: layer.table.name,
  };
  const mapped = isEnumLayer(layer) ? wrapEnumMapping(source, layer) : source;
  return wrapBuffer(mapped, layer);
}

/**
 * 全レイヤーを merge で1本の式に畳み込む。
 * レイヤーが1つだけなら merge せずそのまま返す。
 */
export function buildMergedQuery(layers: Layer[]): QueryNode | null {
  if (layers.length === 0) return null;
  return layers.map(buildLayerQuery).reduce((left, right) => ({
    type: "merge",
    left,
    right,
    default: MERGE_DEFAULT,
    policy: MERGE_POLICY,
  }));
}

/**
 * merge 後の値の型。全レイヤーの実効型が揃っていればそれを、
 * 揃っていなければ null（サーバーに任せる）を返す。
 */
export function mergedValueType(layers: Layer[]): TableDataType | undefined {
  if (layers.length === 0) return undefined;
  const types = new Set(layers.map(effectiveValueType));
  return types.size === 1 ? [...types][0] : undefined;
}

/**
 * 実効型が混在していると kasane が 400 を返すため、事前に検出して UI で知らせる。
 * 混在している型名の一覧を返す（混在していなければ空配列）。
 */
export function mixedValueTypes(layers: Layer[]): TableDataType[] {
  const types = new Set(layers.map(effectiveValueType));
  return types.size > 1 ? [...types] : [];
}
