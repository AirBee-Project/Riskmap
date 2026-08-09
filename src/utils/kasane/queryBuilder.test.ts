import { describe, expect, it } from "vitest";
import type { TableRef } from "../../api/kasane/types";
import { createLayer, type Layer } from "../../stores/layerStore";
import {
  buildLayerQuery,
  buildMergedQuery,
  mergedValueType,
  mixedValueTypes,
} from "./queryBuilder";

const intTable: TableRef = {
  database: "Radio_waves",
  name: "EMS_Radio_waves",
  data_type: "Int",
  max_zoom_level: 25,
  description: "EMC電解強度マップ",
  constraints: { type: "Int", min: 0, max: 100 },
};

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
    expect(buildLayerQuery(createLayer(intTable))).toEqual({
      type: "source",
      database: "Radio_waves",
      table: "EMS_Radio_waves",
    });
  });

  it("バッファ半径のある軸だけ falloffLinear を積む", () => {
    const layer: Layer = {
      ...createLayer(intTable),
      buffer: { x: 3, y: 0, f: 2 },
    };
    const query = buildLayerQuery(layer);

    // 外側が F（最後に積まれる）、その内側が X。Y は半径0なので積まれない。
    expect(query.type).toBe("falloffLinearF");
    expect(query.radius).toBe(2);
    expect(query.z).toBe(25);
    expect(query.policy).toBe("max");
    expect(query.input.type).toBe("falloffLinearX");
    expect(query.input.radius).toBe(3);
    expect(query.input.input.type).toBe("source");
  });

  it("Enum レイヤーは選択肢を Int へ写す mapValues で包む", () => {
    const query = buildLayerQuery(createLayer(enumTable));

    expect(query.type).toBe("mapValues");
    expect(query.output_type).toBe("Int");
    expect(query.default).toBe(0);
    expect(query.input.type).toBe("source");
    // 0-100 を選択肢数で等分した初期値が入る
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
    expect(buildMergedQuery([createLayer(intTable)]).type).toBe("source");
  });

  it("複数レイヤーを policy=max / default=0 で左畳み込みする", () => {
    const layers = [
      createLayer(intTable),
      createLayer(enumTable),
      createLayer(intTable),
    ];
    const query = buildMergedQuery(layers);

    expect(query.type).toBe("merge");
    expect(query.policy).toBe("max");
    expect(query.default).toBe(0);
    // 左畳み込みなので、左側にさらに merge がぶら下がる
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
    expect(mixedValueTypes(layers)).toEqual([]);
  });

  it("Float が混ざると型の混在として検出する", () => {
    const floatLayer = createLayer({
      ...intTable,
      name: "population",
      data_type: "Float",
    });
    const layers = [createLayer(intTable), floatLayer];
    expect(mergedValueType(layers)).toBeUndefined();
    expect(mixedValueTypes(layers).sort()).toEqual(["Float", "Int"]);
  });
});
