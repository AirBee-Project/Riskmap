import { describe, expect, it } from "vitest";
import { formatTickLabel, getTickInterval } from "./ticks";

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const MONTH = 2628000;
const YEAR = 31536000;

/**
 * 閾値の階段なので、境界を1つずらしても例外は出ず目盛りの密度が変わるだけ。
 * 画面を見ないと気づけないため、段の切り替わりそのものを固定する。
 */
describe("getTickInterval", () => {
  it("表示範囲が広がるほど刻みも粗くなる（単調性）", () => {
    const durations = [
      HOUR,
      HOUR * 3,
      HOUR * 13,
      DAY * 3,
      DAY * 11,
      MONTH * 3,
      YEAR * 6,
    ];
    const intervals = durations.map(getTickInterval);
    for (let i = 1; i < intervals.length; i++) {
      expect(intervals[i]).toBeGreaterThanOrEqual(intervals[i - 1]);
    }
  });

  it("各段の境界ちょうどでは、まだ細かいほうの刻みを使うこと", () => {
    expect(getTickInterval(HOUR * 2)).toBe(MINUTE * 10);
    expect(getTickInterval(HOUR * 2 + 1)).toBe(HOUR);

    expect(getTickInterval(DAY * 2)).toBe(HOUR * 6);
    expect(getTickInterval(DAY * 2 + 1)).toBe(DAY);

    expect(getTickInterval(DAY * 10)).toBe(DAY);
    expect(getTickInterval(DAY * 10 + 1)).toBe(DAY * 5);

    expect(getTickInterval(MONTH * 2)).toBe(DAY * 5);
    expect(getTickInterval(MONTH * 2 + 1)).toBe(MONTH);

    expect(getTickInterval(YEAR)).toBe(MONTH);
    expect(getTickInterval(YEAR + 1)).toBe(MONTH * 3);

    expect(getTickInterval(YEAR * 5)).toBe(MONTH * 3);
    expect(getTickInterval(YEAR * 5 + 1)).toBe(YEAR);
  });

  it("極端な入力でも刻みが 0 や負にならないこと", () => {
    expect(getTickInterval(0)).toBeGreaterThan(0);
    expect(getTickInterval(YEAR * 1000)).toBeGreaterThan(0);
  });
});

describe("formatTickLabel", () => {
  const timestamp = new Date("2025-03-04T05:06:00").getTime() / 1000;

  it("刻みが年なら年だけを出すこと", () => {
    expect(formatTickLabel(timestamp, YEAR)).toBe("2025年");
  });

  it("刻みが日なら月日を出すこと", () => {
    expect(formatTickLabel(timestamp, DAY)).toBe("3/4");
  });

  it("刻みが時間以下なら時刻を出し、分を2桁に揃えること", () => {
    expect(formatTickLabel(timestamp, HOUR)).toBe("5:06");
  });
});
