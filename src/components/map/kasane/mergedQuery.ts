// 複数レイヤーを1本のクエリにまとめる。1タイルにつき1リクエストに抑えるため。

import type { TableDataType } from "../../../api/kasane/types";
import { isTemporalLayer, type Layer } from "../../../stores/layerStore";
import {
  buildMergedQuery,
  effectiveValueType,
  mergedValueType,
} from "../../../utils/kasane/queryBuilder";

export type TableSource = {
  database: string;
  table: string;
  valueType: TableDataType;
};

export type MergedQuery = {
  layers: Layer[];
  valueType: TableDataType | undefined;
  maxZoom: number;
  key: string;
  isTemporal: boolean;
  /** 時間範囲プローブ用。falloff を挟まない素のテーブル */
  sources: TableSource[];
};

/** クエリ内容が同じなら同じ key になればよいので、衝突耐性より短さを優先した djb2 */
function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16);
}

function createMergedQuery(layers: Layer[]): MergedQuery | null {
  const canonical = buildMergedQuery(layers);
  if (!canonical) return null;
  return {
    layers,
    valueType: mergedValueType(layers),
    maxZoom: Math.max(...layers.map((l) => l.table.max_zoom_level)),
    key: fingerprint(JSON.stringify(canonical)),
    isTemporal: layers.some(isTemporalLayer),
    sources: layers.filter(isTemporalLayer).map((l) => ({
      database: l.table.database,
      table: l.table.name,
      valueType: l.table.data_type,
    })),
  };
}

/**
 * merge は値の型が揃っていないと 400 になり、時間の有無で必要な属性も違う。
 * そのため (値の型, is_temporal) ごとにクエリを分ける。
 */
export function createMergedQueries(layers: Layer[]): MergedQuery[] {
  const groups = new Map<string, Layer[]>();
  for (const layer of layers) {
    const key = `${effectiveValueType(layer)}-${isTemporalLayer(layer)}`;
    const group = groups.get(key);
    if (group) group.push(layer);
    else groups.set(key, [layer]);
  }
  return [...groups.values()]
    .map(createMergedQuery)
    .filter((q): q is MergedQuery => q !== null);
}
