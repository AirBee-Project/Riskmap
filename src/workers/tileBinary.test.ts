import { RangeId } from "@airbee-project/spatial-id/spatial-id";
import { beforeEach, describe, expect, it } from "vitest";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import { clearBufferPool, releaseBuffers } from "./bufferPool";
import { voxelToGeometry } from "./fixtures/voxelToGeometry";
import { tileTransferables, voxelInfoAt } from "./sidWorkerProtocol";
import { buildTileBinary } from "./tileBinary";

/** voxelToGeometry は Senri と共通の時空間ID定義 */

const HEATMAP_DOMAIN: [number, number] = [0, 100];

const entries: [RangeId, number][] = [
  // 範囲（x方向2セル・f方向4セル）
  [RangeId.create(21, [1, 4], [1871946, 1871947], 770144), 0],
  // 単一セル
  [RangeId.create(21, 3, 1871950, 770150), 0],
  [RangeId.create(18, [-3, -1], [232847, 232849], [103246, 103248]), 100],
];

function expectedFor(
  id: RangeId,
  color: ReturnType<ReturnType<typeof createHeatmapColorScale>>,
) {
  return voxelToGeometry(
    {
      z: id.z,
      fMin: id.f[0],
      fMax: id.f[1],
      xMin: id.x[0],
      xMax: id.x[1],
      yMin: id.y[0],
      yMax: id.y[1],
    },
    color,
  );
}

// プールはモジュール状態なので、テストを実行順に依存させないよう毎回空にする
beforeEach(clearBufferPool);

describe("buildTileBinary", () => {
  it("rangeId 1件につき箱1個で、頂点も高さも voxelToGeometry と一致する", () => {
    const tile = buildTileBinary(entries, HEATMAP_DOMAIN);

    expect(tile.count).toBe(3);
    expect(tile.positions.length).toBe(3 * 5 * 3);

    const scale = createHeatmapColorScale(HEATMAP_DOMAIN);
    entries.forEach(([id, value], i) => {
      const color = scale(value);
      const geom = expectedFor(id, color);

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
    });
    expect(tile.startIndices[tile.count]).toBe(tile.count * 5);
  });

  it("同じ値は辞書で共有する", () => {
    const tile = buildTileBinary(entries, HEATMAP_DOMAIN);
    expect(tile.dictionary).toEqual([0, 100]);
    expect(Array.from(tile.valueRefs)).toEqual([0, 0, 1]);
  });

  it("ツールチップの空間IDは範囲を min:max で表す", () => {
    const tile = buildTileBinary(entries, HEATMAP_DOMAIN);

    expect(voxelInfoAt(tile, 0)?.voxelId).toBe("21/1:4/1871946:1871947/770144");
    expect(voxelInfoAt(tile, 1)?.voxelId).toBe("21/3/1871950/770150");
    expect(voxelInfoAt(tile, 0)?.value).toBe(0);
    expect(voxelInfoAt(tile, 2)?.value).toBe(100);
  });

  it("空でも壊れない", () => {
    const tile = buildTileBinary([], HEATMAP_DOMAIN);
    expect(tile.count).toBe(0);
    expect(tile.positions.length).toBe(0);
    expect(tile.startIndices.length).toBe(1);
  });
});

describe("バッファ再利用", () => {
  it("使い回したバッファに前回の値が残らない", () => {
    const big: [RangeId, number][] = Array.from({ length: 40 }, (_, k) => [
      RangeId.create(21, [1, 2], [1871946 + k, 1871947 + k], 770144 + k),
      50,
    ]);

    const first = buildTileBinary(big, HEATMAP_DOMAIN);
    releaseBuffers(tileTransferables(first) as ArrayBuffer[]);

    const second = buildTileBinary(entries, HEATMAP_DOMAIN);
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
  it('リングは反時計回り(CCW)。_windingOrder:"CCW" と一致していること', () => {
    const tile = buildTileBinary(entries, HEATMAP_DOMAIN);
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
    const tile = buildTileBinary(entries, HEATMAP_DOMAIN);
    expect(tile.startIndices.length).toBe(tile.count + 1);
    expect(tile.startIndices[tile.count]).toBe(tile.count * 5);
  });
});
