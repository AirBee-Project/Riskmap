import { describe, expect, it } from "vitest";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import { voxelToGeometry } from "../utils/parser/voxelToGeometry";
import {
  buildTileBinary,
  correctedAlpha,
  type RawResponse,
} from "./tileBinary";

/**
 * バイナリ化した描画パスが、従来の VoxelGeometry 経由の描画と
 * 同じ座標・半径・色を出すことを固定する。
 */

const DEFAULT_COLOR = { r: 220, g: 120, b: 20, a: 160 };
const HEATMAP_DOMAIN: [number, number] = [0, 100];
const LAT_METERS = 111320;

const response: RawResponse = {
  dictionary: [0, 50, 100],
  data: [
    {
      valueRef: 0,
      spatialIds: [
        { z: 18, f: 3, x: 232847, y: 103246 },
        { z: 18, f: -1, x: 232848, y: 103246 },
      ],
    },
    {
      valueRef: 2,
      spatialIds: [{ z: 20, f: 12, x: 931386, y: 412987 }],
    },
  ],
};

describe("buildTileBinary", () => {
  const stackDepth = 21;

  it("従来の voxelToGeometry と同じ位置・半径・色を出す", () => {
    const tile = buildTileBinary(response, {
      heatmapDomain: HEATMAP_DOMAIN,
      defaultColor: DEFAULT_COLOR,
      stackDepth,
    });

    expect(tile.count).toBe(3);

    const scale = createHeatmapColorScale(HEATMAP_DOMAIN);
    let i = 0;
    for (const group of response.data ?? []) {
      const cellColor = scale(
        (response.dictionary ?? [])[group.valueRef] as number,
      );
      const alpha = correctedAlpha(cellColor.a, stackDepth);

      for (const sid of group.spatialIds) {
        const f = sid.f as number;
        const x = sid.x as number;
        const y = sid.y as number;
        const geom = voxelToGeometry(
          {
            z: sid.z,
            fMin: f,
            fMax: f,
            xMin: x,
            xMax: x,
            yMin: y,
            yMax: y,
          },
          cellColor,
        );

        // 位置は従来と同じくセルの北東角 + 高度
        expect(tile.positions[i * 3]).toBeCloseTo(geom.points[0][0], 12);
        expect(tile.positions[i * 3 + 1]).toBeCloseTo(geom.points[0][1], 12);
        expect(tile.positions[i * 3 + 2]).toBe(geom.altitude);

        // 半径は従来の cellRadius と同じ式
        const expectedRadius =
          (Math.abs(geom.points[0][1] - geom.points[2][1]) * LAT_METERS) / 2;
        expect(tile.radii[i]).toBeCloseTo(expectedRadius, 3);

        expect(Array.from(tile.colors.slice(i * 4, i * 4 + 4))).toEqual([
          cellColor.r,
          cellColor.g,
          cellColor.b,
          alpha,
        ]);

        expect(tile.zs[i]).toBe(sid.z);
        expect(tile.fs[i]).toBe(f);
        expect(tile.xs[i]).toBe(x);
        expect(tile.ys[i]).toBe(y);
        expect(tile.valueRefs[i]).toBe(group.valueRef);
        i++;
      }
    }
  });

  it("ヒートマップ対象外の型では defaultColor を使う", () => {
    const tile = buildTileBinary(response, {
      heatmapDomain: null,
      defaultColor: DEFAULT_COLOR,
      stackDepth: 1,
    });

    expect(Array.from(tile.colors.slice(0, 4))).toEqual([
      DEFAULT_COLOR.r,
      DEFAULT_COLOR.g,
      DEFAULT_COLOR.b,
      DEFAULT_COLOR.a,
    ]);
  });

  it("空レスポンスでも壊れない", () => {
    const tile = buildTileBinary(
      { dictionary: [], data: [] },
      {
        heatmapDomain: HEATMAP_DOMAIN,
        defaultColor: DEFAULT_COLOR,
        stackDepth: 1,
      },
    );
    expect(tile.count).toBe(0);
    expect(tile.positions.length).toBe(0);
  });

  it("負の f でも高度が従来と一致する", () => {
    const tile = buildTileBinary(
      {
        dictionary: [10],
        data: [{ valueRef: 0, spatialIds: [{ z: 16, f: -3, x: 100, y: 200 }] }],
      },
      {
        heatmapDomain: HEATMAP_DOMAIN,
        defaultColor: DEFAULT_COLOR,
        stackDepth: 1,
      },
    );
    const geom = voxelToGeometry(
      { z: 16, fMin: -3, fMax: -3, xMin: 100, xMax: 100, yMin: 200, yMax: 200 },
      DEFAULT_COLOR,
    );
    expect(tile.positions[2]).toBe(geom.altitude);
    expect(tile.fs[0]).toBe(-3);
  });
});
