import { describe, expect, it } from "vitest";
import { WINDOW_SECONDS, windowAt, windowOfIndex } from "./timeWindow";

/**
 * 窓の境界がずれるとタイルのキャッシュキーがずれ、
 * 同じ時刻でも取り直しが起きたり隣の窓と二重描画になったりする。
 * 静かに壊れる種類なので境界そのものを検証する。
 */
describe("timeWindow", () => {
  describe("windowOfIndex", () => {
    it("窓は WINDOW_SECONDS 幅で、隣とちょうど1秒差で連続すること", () => {
      const current = windowOfIndex(0);
      const next = windowOfIndex(1);
      expect(current.start).toBe(0);
      expect(current.end).toBe(WINDOW_SECONDS - 1);
      expect(next.start).toBe(current.end + 1);
    });

    it("負のインデックスでも幅が保たれること", () => {
      const window = windowOfIndex(-1);
      expect(window.start).toBe(-WINDOW_SECONDS);
      expect(window.end).toBe(-1);
    });
  });

  describe("windowAt", () => {
    it("窓の開始時刻・途中・終了時刻がすべて同じ窓に属すること", () => {
      const start = windowAt(WINDOW_SECONDS);
      expect(start.index).toBe(1);
      expect(windowAt(WINDOW_SECONDS + 1).index).toBe(1);
      expect(windowAt(start.end).index).toBe(1);
    });

    it("窓の終端の次の秒で、次の窓に移ること", () => {
      const window = windowAt(0);
      expect(windowAt(window.end + 1).index).toBe(1);
    });

    it("返す窓が windowOfIndex と一致すること", () => {
      for (const time of [0, 1, 299, 300, 1234, 86400]) {
        expect(windowAt(time)).toEqual(windowOfIndex(windowAt(time).index));
      }
    });
  });
});
