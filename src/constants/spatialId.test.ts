import { describe, expect, it } from "vitest";
import { f_min, fxy_max } from "./spatialId";

/**
 * 空間IDのインデックス範囲テーブルのテスト
 */
describe("インデックス範囲テーブル", () => {
  it("fxy_max[z] が 2^z - 1 と一致すること", () => {
    expect(fxy_max).toHaveLength(31);
    fxy_max.forEach((value, z) => {
      expect(value).toBe(2 ** z - 1);
    });
  });

  it("f_min[z] が -2^z と一致すること", () => {
    expect(f_min).toHaveLength(31);
    f_min.forEach((value, z) => {
      expect(value).toBe(-(2 ** z));
    });
  });
});
