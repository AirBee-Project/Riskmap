import { describe, expect, it } from "vitest";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import { voxelToGeometry } from "../utils/parser/voxelToGeometry";
import { tileTransferables } from "./kasaneWorkerProtocol";
import {
  buildTileBinary,
  type RawResponse,
  releaseBuffers,
} from "./tileBinary";

/** voxelToGeometry は Senri と共通の時空間ID定義 */

const DEFAULT_COLOR = { r: 220, g: 120, b: 20, a: 160 };
const HEATMAP_DOMAIN: [number, number] = [0, 100];

const response: RawResponse = {
  dictionary: [0, 50, 100],
  data: [
    {
      valueRef: 0,
      spatialIds: [
        // 範囲（x方向2セル・f方向4セル）
        { z: 21, f: [1, 4], x: [1871946, 1871947], y: [770144, 770144] },
        // 単一セル
        { z: 21, f: 3, x: 1871950, y: 770150 },
      ],
    },
    {
      valueRef: 2,
      spatialIds: [
        { z: 18, f: [-3, -1], x: [232847, 232849], y: [103246, 103248] },
      ],
    },
  ],
};

function expectedFor(
  sid: Record<string, unknown>,
  color: typeof DEFAULT_COLOR,
) {
  const rng = (v: unknown): [number, number] =>
    v === undefined
      ? [0, 0]
      : Array.isArray(v)
        ? [v[0] as number, (v.length > 1 ? v[1] : v[0]) as number]
        : [v as number, v as number];
  const [fMin, fMax] = rng(sid.f);
  const [xMin, xMax] = rng(sid.x);
  const [yMin, yMax] = rng(sid.y);
  return voxelToGeometry(
    { z: sid.z as number, fMin, fMax, xMin, xMax, yMin, yMax },
    color,
  );
}

describe("buildTileBinary", () => {
  it("rangeId 1件につき箱1個で、頂点も高さも voxelToGeometry と一致する", () => {
    const tile = buildTileBinary(response, {
      heatmapDomain: HEATMAP_DOMAIN,
      defaultColor: DEFAULT_COLOR,
    });

    expect(tile.count).toBe(3);
    expect(tile.positions.length).toBe(3 * 5 * 3);

    const scale = createHeatmapColorScale(HEATMAP_DOMAIN);
    let i = 0;
    for (const group of response.data ?? []) {
      const color = scale(
        (response.dictionary ?? [])[group.valueRef] as number,
      );
      for (const sid of group.spatialIds) {
        const geom = expectedFor(sid as Record<string, unknown>, color);

        for (let p = 0; p < 5; p++) {
          const o = i * 15 + p * 3;
          expect(tile.positions[o]).toBeCloseTo(geom.points[p][0], 12);
          expect(tile.positions[o + 1]).toBeCloseTo(geom.points[p][1], 12);
          expect(tile.positions[o + 2]).toBe(geom.altitude);
        }
        expect(tile.positions[i * 15]).toBe(tile.positions[i * 15 + 12]);
        expect(tile.positions[i * 15 + 1]).toBe(tile.positions[i * 15 + 13]);

        for (let p = 0; p < 5; p++) {
          expect(tile.elevations[i * 5 + p]).toBeCloseTo(geom.elevation, 3);
          expect(
            Array.from(tile.colors.slice((i * 5 + p) * 4, (i * 5 + p) * 4 + 4)),
          ).toEqual([color.r, color.g, color.b, color.a]);
        }

        expect(tile.startIndices[i]).toBe(i * 5);
        expect(tile.valueRefs[i]).toBe(group.valueRef);
        i++;
      }
    }
    expect(tile.startIndices[tile.count]).toBe(tile.count * 5);
  });

  it("ツールチップの空間IDは範囲を min:max で表す", async () => {
    const { voxelInfoAt } = await import("./kasaneWorkerProtocol");
    const tile = buildTileBinary(response, {
      heatmapDomain: HEATMAP_DOMAIN,
      defaultColor: DEFAULT_COLOR,
    });

    expect(voxelInfoAt(tile, 0)?.voxelId).toBe("21/1:4/1871946:1871947/770144");
    expect(voxelInfoAt(tile, 1)?.voxelId).toBe("21/3/1871950/770150");
    expect(voxelInfoAt(tile, 0)?.value).toBe(0);
    expect(voxelInfoAt(tile, 2)?.value).toBe(100);
  });

  it("ヒートマップ対象外の型では defaultColor を使う", () => {
    const tile = buildTileBinary(response, {
      heatmapDomain: null,
      defaultColor: DEFAULT_COLOR,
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
      { heatmapDomain: HEATMAP_DOMAIN, defaultColor: DEFAULT_COLOR },
    );
    expect(tile.count).toBe(0);
    expect(tile.positions.length).toBe(0);
    expect(tile.startIndices.length).toBe(1);
  });
});

describe("バッファ再利用", () => {
  it("使い回したバッファに前回の値が残らない", () => {
    const big: RawResponse = {
      dictionary: [50],
      data: [
        {
          valueRef: 0,
          spatialIds: Array.from({ length: 40 }, (_, k) => ({
            z: 21,
            f: [1, 2] as [number, number],
            x: [1871946 + k, 1871947 + k] as [number, number],
            y: [770144 + k, 770144 + k] as [number, number],
          })),
        },
      ],
    };
    const req = {
      heatmapDomain: HEATMAP_DOMAIN,
      defaultColor: DEFAULT_COLOR,
    };

    const first = buildTileBinary(big, req);
    releaseBuffers(tileTransferables(first) as ArrayBuffer[]);

    const second = buildTileBinary(response, req);
    expect(second.count).toBe(3);
    expect(second.startIndices[second.count]).toBe(second.count * 5);
    for (let i = 0; i < second.count; i++) {
      expect(second.zs[i]).toBeGreaterThan(0);
      expect(second.startIndices[i]).toBe(i * 5);
    }
    for (let v = 0; v < second.count * 5; v++) {
      expect(Number.isFinite(second.elevations[v])).toBe(true);
      expect(second.elevations[v]).toBeGreaterThan(0);
    }
    for (let p = 0; p < second.count * 15; p++) {
      expect(Number.isFinite(second.positions[p])).toBe(true);
    }
  });
});

describe("_normalize:false の前提", () => {
  const req = { heatmapDomain: HEATMAP_DOMAIN, defaultColor: DEFAULT_COLOR };

  it('リングは反時計回り(CCW)。_windingOrder:"CCW" と一致していること', () => {
    const tile = buildTileBinary(response, req);
    for (let i = 0; i < tile.count; i++) {
      let sum = 0;
      for (let p = 0; p < 4; p++) {
        const a = i * 15 + p * 3;
        const b = i * 15 + (p + 1) * 3;
        sum +=
          tile.positions[a] * tile.positions[b + 1] -
          tile.positions[b] * tile.positions[a + 1];
      }
      expect(sum).toBeGreaterThan(0);
    }
  });

  it("末尾の番兵がある。tesselator が instanceCount に使う", () => {
    const tile = buildTileBinary(response, req);
    expect(tile.startIndices.length).toBe(tile.count + 1);
    expect(tile.startIndices[tile.count]).toBe(tile.count * 5);
  });
});
