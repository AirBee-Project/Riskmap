import { describe, expect, it } from "vitest";
import type { TableRef } from "../../api/kasane/types";
import { createLayer, type Layer } from "../../stores/layerStore";
import {
  buildLayerQuery,
  buildMergedQuery,
  FALLOFF_Z,
  mergedValueType,
  RISK_HEIGHT_COUNT,
  RISK_HEIGHT_Z,
} from "./queryBuilder";

const intTable: TableRef = {
  database: "Radio_waves",
  name: "EMS_Radio_waves",
  data_type: "Int",
  max_zoom_level: 25,
  description: "EMC電解強度マップ",
  constraints: { type: "Int", min: 0, max: 100 },
};

const noBuffer = (table: TableRef): Layer => ({
  ...createLayer(table),
  falloff: { x: 0, y: 0, f: 0 },
});

const enumTable: TableRef = {
  database: "Buildings",
  name: "building_map",
  data_type: "Enum",
  max_zoom_level: 24,
  description: "建物マップ",
  constraints: { type: "Enum", choices: ["low", "mid", "high"] },
};

describe("buildLayerQuery", () => {
  it("バッファ未設定の Int レイヤーは source だけを返す", () => {
    expect(buildLayerQuery(noBuffer(intTable))).toEqual({
      type: "source",
      database: "Radio_waves",
      table: "EMS_Radio_waves",
    });
  });

  it("バッファ半径のある軸だけ falloff を積む", () => {
    const layer: Layer = {
      ...createLayer(intTable),
      falloff: { x: 3, y: 0, f: 2 },
    };
    const query = buildLayerQuery(layer);
    expect(query.type).toBe("falloffF");
    expect(query.radius).toBe(2);
    expect(query.z).toBe(FALLOFF_Z);
    expect(query.policy).toBe("max");
    expect(query.input.type).toBe("falloffX");
    expect(query.input.radius).toBe(3);
    expect(query.input.input.type).toBe("source");
  });

  it("Enum レイヤーは選択肢を Int へ写す mapValues で包む", () => {
    const query = buildLayerQuery(noBuffer(enumTable));

    expect(query.type).toBe("mapValues");
    expect(query.output_type).toBe("Int");
    expect(query.default).toBe(0);
    expect(query.input.type).toBe("source");
    expect(query.mapping).toEqual([
      { from: "low", to: 0 },
      { from: "mid", to: 50 },
      { from: "high", to: 100 },
    ]);
  });
});

describe("buildMergedQuery", () => {
  it("レイヤーが無ければ null", () => {
    expect(buildMergedQuery([])).toBeNull();
  });

  it("1レイヤーなら merge で包まない", () => {
    expect(buildMergedQuery([noBuffer(intTable)]).type).toBe("source");
  });

  it("複数レイヤーを policy=max / default=0 で左畳み込みする", () => {
    const layers = [
      noBuffer(intTable),
      noBuffer(enumTable),
      noBuffer(intTable),
    ];
    const query = buildMergedQuery(layers);

    expect(query.type).toBe("merge");
    expect(query.policy).toBe("max");
    expect(query.default).toBe(0);
    expect(query.left.type).toBe("merge");
    expect(query.left.left.type).toBe("source");
    expect(query.left.right.type).toBe("mapValues");
    expect(query.right.type).toBe("source");
  });
});

describe("値の型", () => {
  it("Enum は mapValues 後に Int 扱いなので Int レイヤーと揃う", () => {
    const layers = [createLayer(intTable), createLayer(enumTable)];
    expect(mergedValueType(layers)).toBe("Int");
  });

  it("Presence が混ざると型の混在として検出する", () => {
    const presenceLayer = createLayer({
      ...intTable,
      name: "route",
      data_type: "Presence",
      constraints: null,
    });
    const layers = [createLayer(intTable), presenceLayer];
    expect(mergedValueType(layers)).toBeUndefined();
  });
});

describe("値域の正規化", () => {
  const scaled = (min: number, max: number, table = intTable): Layer => ({
    ...createLayer(table),
    falloff: { x: 0, y: 0, f: 0 },
    intScale: { fn: "linear", min, max },
  });

  it("既定の 0-100 のままなら mathValues を積まない", () => {
    expect(buildLayerQuery(scaled(0, 100)).type).toBe("source");
  });

  it("0-100 を 10-40 へ写す", () => {
    const query = buildLayerQuery(scaled(10, 40));
    // add(10) ← multiply(0.3) ← source
    expect(query.type).toBe("mathValues");
    expect(query.operator).toBe("add");
    expect(query.operand).toBe(10);
    expect(query.input.operator).toBe("multiply");
    expect(query.input.operand).toBeCloseTo(0.3, 12);
    expect(query.input.input.type).toBe("source");
  });

  it("下限が 0 のままなら add を積まない", () => {
    const query = buildLayerQuery(scaled(0, 50));
    expect(query.operator).toBe("multiply");
    expect(query.operand).toBeCloseTo(0.5, 12);
    expect(query.input.type).toBe("source");
  });

  it("falloff の後段に掛ける", () => {
    const layer: Layer = {
      ...createLayer(intTable),
      falloff: { x: 3, y: 0, f: 0 },
      intScale: { fn: "linear", min: 0, max: 50 },
    };
    const query = buildLayerQuery(layer);
    expect(query.type).toBe("mathValues");
    expect(query.input.type).toBe("falloffX");
  });

  it("Presence には掛けない", () => {
    const presence = {
      ...intTable,
      name: "route",
      data_type: "Presence",
      constraints: null,
    } as TableRef;
    expect(buildLayerQuery(scaled(10, 40, presence)).type).toBe("source");
  });
});

describe("zoomOut の位置", () => {
  it("outputZoom を渡すと source の直後に zoomOut が入る", () => {
    const layer: Layer = {
      ...createLayer(intTable),
      falloff: { x: 3, y: 0, f: 0 },
    };
    const query = buildLayerQuery(layer, 19);
    expect(query.type).toBe("falloffX");
    expect(query.input.type).toBe("zoomOut");
    expect(query.input.z).toBe(19);
    expect(query.input.input.type).toBe("source");
  });

  it("falloff の z は FALLOFF_Z 固定で、画面のズームに依存しない", () => {
    const layer: Layer = {
      ...createLayer(intTable),
      falloff: { x: 3, y: 0, f: 0 },
    };
    expect(buildLayerQuery(layer, 19).z).toBe(FALLOFF_Z);
    expect(buildLayerQuery(layer, 25).z).toBe(FALLOFF_Z);
    expect(buildLayerQuery(layer).z).toBe(FALLOFF_Z);
  });

  it("Enum は文字列のままでは畳めないので mapValues の後に置く", () => {
    let node = buildLayerQuery(createLayer(enumTable), 19);
    while (node.type !== "zoomOut") node = node.input;
    expect(node.input.type).toBe("mapValues");
    expect(node.input.input.type).toBe("source");
  });

  it("outputZoom を渡さなければ zoomOut を入れない", () => {
    expect(
      JSON.stringify(buildLayerQuery(createLayer(intTable))),
    ).not.toContain("zoomOut");
  });

  it("レイヤーごとに zoomOut が入り、merge は畳んだ後に効く", () => {
    const layers = [createLayer(intTable), createLayer(intTable)];
    const query = buildMergedQuery(layers, 19).input;
    expect(query.type).toBe("merge");
    for (const side of [query.left, query.right]) {
      expect(JSON.stringify(side)).toContain('"zoomOut"');
    }
  });
});

describe("建物レイヤーの元データ除去", () => {
  const bldgTable: TableRef = {
    ...intTable,
    database: "plateau2",
    name: "bldg_risk",
  };
  const tranTable: TableRef = {
    ...intTable,
    database: "plateau2",
    name: "tran_risk",
  };
  const withFalloff = (table: TableRef): Layer => ({
    ...createLayer(table),
    falloff: { x: 5, y: 5, f: 3 },
  });

  it("bldg_ で始まるテーブルは difference で元セルを引く", () => {
    const query = buildLayerQuery(withFalloff(bldgTable), 19);
    expect(query.type).toBe("difference");
    expect(query.left.type).toBe("falloffF");
    expect(query.right.type).toBe("zoomOut");
  });

  it("引く相手は zoomOut 後のセルで、解像度を揃える", () => {
    const query = buildLayerQuery(withFalloff(bldgTable), 19);
    expect(query.right.z).toBe(19);
  });

  it("建物以外は引かない", () => {
    expect(buildLayerQuery(withFalloff(tranTable), 19).type).toBe("falloffF");
    expect(buildLayerQuery(withFalloff(intTable), 19).type).toBe("falloffF");
  });

  it("バッファが無い建物は左右が同じになり、何も残らない", () => {
    const noBufferBldg: Layer = {
      ...createLayer(bldgTable),
      falloff: { x: 0, y: 0, f: 0 },
    };
    const query = buildLayerQuery(noBufferBldg, 19);
    expect(query.type).toBe("difference");
    expect(query.left).toEqual(query.right);
  });
});

describe("高さの統一", () => {
  it("merge の後に extrudeF を積み、個数ぶんのマスにする", () => {
    const query = buildMergedQuery([createLayer(intTable)], 19);
    expect(query.type).toBe("extrudeF");
    expect(query.z).toBe(RISK_HEIGHT_Z);
    expect(query.start).toBe(0);
    expect(query.end).toBe(RISK_HEIGHT_COUNT - 1);
  });

  it("outputZoom を渡さなければ extrudeF を積まない", () => {
    expect(buildMergedQuery([createLayer(intTable)]).type).not.toBe("extrudeF");
  });
});
