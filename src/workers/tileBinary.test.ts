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
      timeOrigin: null,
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
      timeOrigin: null,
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
      timeOrigin: null,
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
        timeOrigin: null,
      },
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
      timeOrigin: null,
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
  const req = {
    heatmapDomain: HEATMAP_DOMAIN,
    defaultColor: DEFAULT_COLOR,
    timeOrigin: null,
  };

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

describe("Arrow の時間範囲", () => {
  /** サーバは要求が i=1 でも、同じ値が続く区間を i=60 などにまとめて返す */
  async function arrowTable(
    rows: { i: bigint; tMin: bigint; tMax: bigint; value?: number }[],
  ) {
    const { tableFromArrays, vectorFromArray, Dictionary, Uint32, Float64 } =
      await import("apache-arrow");
    return tableFromArrays({
      // tableFromArrays の型は Vector を受け付けないが実行時には通る
      value: vectorFromArray(
        rows.map((r) => r.value ?? 50),
        new Dictionary(new Float64(), new Uint32()),
      ) as unknown as Float64Array,
      z: Uint8Array.from(rows.map(() => 17)),
      fMin: Int32Array.from(rows.map(() => 0)),
      fMax: Int32Array.from(rows.map(() => 0)),
      xMin: Uint32Array.from(rows.map(() => 116856)),
      xMax: Uint32Array.from(rows.map(() => 116856)),
      yMin: Uint32Array.from(rows.map(() => 48490)),
      yMax: Uint32Array.from(rows.map(() => 48490)),
      i: BigInt64Array.from(rows.map((r) => r.i)),
      tMin: BigInt64Array.from(rows.map((r) => r.tMin)),
      tMax: BigInt64Array.from(rows.map((r) => r.tMax)),
    });
  }

  const req = {
    heatmapDomain: HEATMAP_DOMAIN,
    defaultColor: DEFAULT_COLOR,
    timeOrigin: 1773034500,
  };

  it("i を掛けて絶対秒に戻す", async () => {
    const { buildTileBinaryFromArrow } = await import("./tileBinary");
    // i=60, t=29550575 → 絶対 1773034500..1773034560 → origin 相対 0..60
    const tile = buildTileBinaryFromArrow(
      await arrowTable([{ i: 60n, tMin: 29550575n, tMax: 29550575n }]),
      req,
    );
    expect(tile.timeSpans?.[0]).toBe(0);
    expect(tile.timeSpans?.[1]).toBe(60);
  });

  it("i=1 はそのまま UNIX 秒として扱う", async () => {
    const { buildTileBinaryFromArrow } = await import("./tileBinary");
    const tile = buildTileBinaryFromArrow(
      await arrowTable([{ i: 1n, tMin: 1773034520n, tMax: 1773034529n }]),
      req,
    );
    expect(tile.timeSpans?.[0]).toBe(20);
    expect(tile.timeSpans?.[1]).toBe(30);
  });
});

describe("Arrow の辞書", () => {
  async function valueTable(values: number[]) {
    const { tableFromArrays, vectorFromArray, Dictionary, Uint32, Float64 } =
      await import("apache-arrow");
    return tableFromArrays({
      value: vectorFromArray(
        values,
        new Dictionary(new Float64(), new Uint32()),
      ) as unknown as Float64Array,
      z: Uint8Array.from(values.map(() => 17)),
      fMin: Int32Array.from(values.map(() => 0)),
      fMax: Int32Array.from(values.map(() => 0)),
      xMin: Uint32Array.from(values.map((_, k) => 116856 + k)),
      xMax: Uint32Array.from(values.map((_, k) => 116856 + k)),
      yMin: Uint32Array.from(values.map(() => 48490)),
      yMax: Uint32Array.from(values.map(() => 48490)),
    });
  }

  const req = {
    heatmapDomain: HEATMAP_DOMAIN,
    defaultColor: DEFAULT_COLOR,
    timeOrigin: null,
  };

  it("valueRef は辞書の添字であって値そのものではない", async () => {
    const { buildTileBinaryFromArrow } = await import("./tileBinary");
    const tile = buildTileBinaryFromArrow(await valueTable([100, 5, 100]), req);

    for (let i = 0; i < tile.count; i++) {
      expect(tile.valueRefs[i]).toBeLessThan(tile.dictionary.length);
    }
    expect(tile.dictionary[tile.valueRefs[0]]).toBe(100);
    expect(tile.dictionary[tile.valueRefs[1]]).toBe(5);
    expect(tile.dictionary[tile.valueRefs[2]]).toBe(100);
  });

  it("添字を取り違えると既定色に落ちるので、色がヒートマップ通りか確かめる", async () => {
    const { buildTileBinaryFromArrow } = await import("./tileBinary");
    const scale = createHeatmapColorScale(HEATMAP_DOMAIN);
    const tile = buildTileBinaryFromArrow(await valueTable([100, 5]), req);

    const colorOf = (i: number) =>
      Array.from(tile.colors.slice(i * 5 * 4, i * 5 * 4 + 4));
    for (const [i, v] of [100, 5].entries()) {
      const c = scale(v);
      expect(colorOf(i)).toEqual([c.r, c.g, c.b, c.a]);
      expect(colorOf(i)).not.toEqual([
        DEFAULT_COLOR.r,
        DEFAULT_COLOR.g,
        DEFAULT_COLOR.b,
        DEFAULT_COLOR.a,
      ]);
    }
  });
});
