import type { Query, ReadMode } from "@airbee-project/spatial-id/query";
import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../stores/layerStore";
import type { QueryLayerSpec } from "../../workers/sidWorkerProtocol";

/** falloff の基準ズーム */
const FALLOFF_Z = 23;

/** 高さを揃えるマスの基準ズームと個数 */
const EXTRUDE_Z = 23;
const EXTRUDE_COUNT = 20;

export type QueryInput<M extends ReadMode> = {
  source: Query<number, M>;
  spec: QueryLayerSpec;
};

function buildLayerQuery<M extends ReadMode>(
  { source, spec }: QueryInput<M>,
  outputZoom: number,
): Query<number, M> {
  const { x, y, f } = spec.falloff;

  let query = source.zoomOut(outputZoom, "max");
  if (x > 0) query = query.falloffX(FALLOFF_Z, x, "max");
  if (y > 0) query = query.falloffY(FALLOFF_Z, y, "max");
  if (f > 0) query = query.falloffF(FALLOFF_Z, f, "max");

  const { min, max } = spec.intScale;
  if (min === COLOR_SCALE_MIN && max === COLOR_SCALE_MAX) return query;
  const gain = (max - min) / (COLOR_SCALE_MAX - COLOR_SCALE_MIN);
  return query.mapValues((value) => Math.round(value * gain + min));
}

/** 全レイヤーを max で重ね、高さ方向に引き延ばした1本のクエリにする */
export function buildTileQuery<M extends ReadMode>(
  inputs: QueryInput<M>[],
  outputZoom: number,
): Query<number, M> {
  const merged = inputs
    .map((input) => buildLayerQuery(input, outputZoom))
    .reduce((left, right) => left.merge(right, "max") as Query<number, M>);
  return merged.extrudeF(EXTRUDE_Z, 0, EXTRUDE_COUNT - 1, "max");
}
