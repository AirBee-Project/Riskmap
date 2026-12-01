import type { RangeId } from "@airbee-project/spatial-id/spatial-id";
import { heatmapColor } from "../utils/color/heatmap";

/**
 * タイル1枚ぶんのボクセル。SolidPolygonLayer の binary data の形そのままで、Worker から転送してそのまま渡す。
 * 押し出しの高さと色は、binary では頂点ごとに要る。
 */
export type VoxelTile = {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPolygon: { value: Float64Array; size: 3 };
    getFillColor: { value: Uint8Array; size: 4 };
    getElevation: { value: Float32Array; size: 1 };
  };
  /** TileLayer の maxCacheByteSize が見る */
  byteLength: number;
};

/** 1ボクセル = 閉じたリング（最後の頂点は最初と同じ） */
const RING = 5;

export const VoxelTile = {
  /** 値は 0〜100 の整数に収まる前提で、色を先に作っておいて引く */
  build(entries: [RangeId, number][]): VoxelTile {
    const palette = Array.from({ length: 101 }, (_, value) =>
      heatmapColor(value),
    );
    const positions = new Float64Array(entries.length * RING * 3);
    const colors = new Uint8Array(entries.length * RING * 4);
    const elevations = new Float32Array(entries.length * RING);
    const startIndices = Uint32Array.from(
      { length: entries.length + 1 },
      (_, i) => i * RING,
    );

    entries.forEach(([id, value], i) => {
      const n = 2 ** id.z;
      const lon = (x: number) => (x / n) * 360 - 180;
      const lat = (y: number) =>
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
      const [west, east] = [lon(id.x[0]), lon(id.x[1] + 1)];
      const [north, south] = [lat(id.y[0]), lat(id.y[1] + 1)];
      const metersPerF = 33554432 / n;
      const altitude = id.f[0] * metersPerF;

      const ring = [
        [east, north],
        [west, north],
        [west, south],
        [east, south],
        [east, north],
      ];
      const color =
        palette[Math.max(0, Math.min(100, Math.round(value)))] ?? palette[0];
      ring.forEach(([x, y], k) => {
        const v = i * RING + k;
        positions.set([x, y, altitude], v * 3);
        colors.set(color, v * 4);
      });
      elevations.fill(
        (id.f[1] - id.f[0] + 1) * metersPerF,
        i * RING,
        (i + 1) * RING,
      );
    });

    return {
      length: entries.length,
      startIndices,
      attributes: {
        getPolygon: { value: positions, size: 3 },
        getFillColor: { value: colors, size: 4 },
        getElevation: { value: elevations, size: 1 },
      },
      byteLength:
        positions.byteLength +
        colors.byteLength +
        elevations.byteLength +
        startIndices.byteLength,
    };
  },

  transferables(tile: VoxelTile): ArrayBuffer[] {
    const { getPolygon, getFillColor, getElevation } = tile.attributes;
    return [
      tile.startIndices.buffer,
      getPolygon.value.buffer,
      getFillColor.value.buffer,
      getElevation.value.buffer,
    ];
  },
};
