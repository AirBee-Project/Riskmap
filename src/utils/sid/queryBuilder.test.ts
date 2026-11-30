import { SpatialIdMap } from "@airbee-project/spatial-id/collection/mem";
import { Query } from "@airbee-project/spatial-id/query";
import { RangeId, SingleId } from "@airbee-project/spatial-id/spatial-id";
import { describe, expect, it } from "vitest";
import type { QueryLayerSpec } from "../../workers/sidWorkerProtocol";
import { buildTileQuery, type QueryInput } from "./queryBuilder";

const NO_FALLOFF = { x: 0, y: 0, f: 0 };
const IDENTITY_SCALE = { fn: "linear", min: 0, max: 100 } as const;

function input(
  entries: [SingleId, number][],
  patch: Partial<QueryLayerSpec> = {},
): QueryInput<{ sync: true }> {
  return {
    source: Query.from(new SpatialIdMap<number>(entries)),
    spec: {
      url: "",
      valueType: "u32",
      falloff: NO_FALLOFF,
      intScale: IDENTITY_SCALE,
      ...patch,
    },
  };
}

function valuesOf(query: Query<number, { sync: true }>): number[] {
  return [...query.get(RangeId.WHOLE)].map(([, value]) => value);
}

describe("buildTileQuery", () => {
  it("レイヤーを max で重ねる", () => {
    const at = SingleId.create(23, 0, 100, 100);
    const query = buildTileQuery([input([[at, 10]]), input([[at, 30]])], 23);
    expect(new Set(valuesOf(query))).toEqual(new Set([30]));
  });

  it("カラースケールの範囲で値を変換する", () => {
    const at = SingleId.create(23, 0, 100, 100);
    const query = buildTileQuery(
      [input([[at, 50]], { intScale: { fn: "linear", min: 0, max: 200 } })],
      23,
    );
    expect(new Set(valuesOf(query))).toEqual(new Set([100]));
  });
});
