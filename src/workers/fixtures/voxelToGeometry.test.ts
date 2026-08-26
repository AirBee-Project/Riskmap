import { describe, expect, it } from "vitest";
import type { RGBAColor } from "../../types/geometry/color";
import type { SpatialVoxel } from "./voxelToGeometry";
import { voxelToGeometry, voxelToIdString } from "./voxelToGeometry";

describe("voxelToGeometry", () => {
  const dummyColor: RGBAColor = { r: 15, g: 118, b: 110, a: 255 };

  describe("voxelToIdString", () => {
    it("範囲・時間表現を持たない標準的なボクセルの文字列化", () => {
      const voxel: SpatialVoxel = {
        z: 10,
        fMin: 5,
        fMax: 5,
        xMin: 100,
        xMax: 100,
        yMin: 200,
        yMax: 200,
      };
      expect(voxelToIdString(voxel)).toBe("10/5/100/200");
    });

    it("範囲表現を持つボクセルの文字列化", () => {
      const voxel: SpatialVoxel = {
        z: 10,
        fMin: 1,
        fMax: 3,
        xMin: 100,
        xMax: 105,
        yMin: 200,
        yMax: 202,
      };
      expect(voxelToIdString(voxel)).toBe("10/1:3/100:105/200:202");
    });

    it("時間表現と範囲表現を併せ持つボクセルの文字列化", () => {
      const voxel: SpatialVoxel = {
        z: 10,
        fMin: 5,
        fMax: 5,
        xMin: 100,
        xMax: 100,
        yMin: 200,
        yMax: 200,
        temporalId: {
          i: 60,
          tMin: 100,
          tMax: 101,
        },
      };
      expect(voxelToIdString(voxel)).toBe("10/5/100/200_60/100:101");
    });
  });

  describe("voxelToGeometry", () => {
    it("ズームレベル10の単一ボクセルの地理変換が正しいこと", () => {
      const voxel: SpatialVoxel = {
        z: 10,
        fMin: 5,
        fMax: 5,
        xMin: 100,
        xMax: 100,
        yMin: 200,
        yMax: 200,
        temporalId: {
          i: 60,
          tMin: 100,
          tMax: 100,
        },
      };

      const geometry = voxelToGeometry(voxel, dummyColor);

      expect(geometry.points[1][0]).toBeCloseTo(-144.84375, 5);
      expect(geometry.points[0][0]).toBeCloseTo(-144.4921875, 5);

      expect(geometry.altitude).toBe(163840);
      expect(geometry.elevation).toBe(32768);

      expect(geometry.startTime).toBe(6000);
      expect(geometry.endTime).toBe(6060);

      expect(geometry.voxelId).toBe("10/5/100/200_60/100");
      expect(geometry.color).toEqual(dummyColor);
    });

    it("範囲結合されたボクセルでも正しく全体の幾何境界が得られること", () => {
      const voxel: SpatialVoxel = {
        z: 10,
        fMin: 1,
        fMax: 2,
        xMin: 100,
        xMax: 101,
        yMin: 200,
        yMax: 201,
      };

      const geometry = voxelToGeometry(voxel, dummyColor);

      expect(geometry.points[1][0]).toBeCloseTo(-144.84375, 5);
      expect(geometry.points[0][0]).toBeCloseTo(-144.140625, 5);

      expect(geometry.altitude).toBe(32768);
      expect(geometry.elevation).toBe(65536);
    });
    describe("緯度", () => {
      const latAt = (y: number, z = 10): number =>
        voxelToGeometry(
          { z, fMin: 0, fMax: 0, xMin: 0, xMax: 0, yMin: y, yMax: y },
          dummyColor,
        ).points[0][1];

      const specYIndex = (latDeg: number, z: number): number => {
        const lat = (latDeg * Math.PI) / 180;
        const n = 2 ** z;
        return Math.floor(
          (n / 2) * (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI),
        );
      };

      it("仕様書 2.4.2 の y インデックス算出式と往復すること", () => {
        for (const z of [1, 10, 18]) {
          const last = 2 ** z - 1;
          for (const y of [0, 1, Math.floor(last / 2), last]) {
            // タイル中心の緯度を順変換に通すと元の y に戻る
            const center = (latAt(y, z) + latAt(y + 1, z)) / 2;
            expect(specYIndex(center, z)).toBe(y);
          }
        }
      });

      it("北端がメルカトルの限界、中央が赤道、赤道を挟んで対称であること", () => {
        expect(latAt(0)).toBeCloseTo(85.0511287798066, 9);
        expect(latAt(512)).toBeCloseTo(0, 9);
        expect(latAt(200)).toBeCloseTo(-latAt(824), 9);
      });
    });
  });
});
