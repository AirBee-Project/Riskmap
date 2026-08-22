import { describe, expect, it } from "vitest";
import {
  COMMIT_INTERVAL_MS,
  createPlaybackClock,
  MAX_DELTA_SECONDS,
  resetPlaybackClock,
  stepPlayback,
} from "./playbackClock";

/** 60fps を模した擬似クロックで n 秒ぶん回す */
function run(seconds: number, speed: number, fps = 60) {
  const clock = createPlaybackClock();
  const frames = Math.round(seconds * fps);
  let commits = 0;
  let advanced = 0;
  for (let f = 0; f <= frames; f++) {
    const advance = stepPlayback(clock, (f / fps) * 1000, speed);
    if (advance !== null) {
      commits++;
      advanced += advance;
    }
  }
  return { commits, advanced, pending: clock.pending };
}

describe("stepPlayback", () => {
  it("毎フレームではなく COMMIT_INTERVAL_MS ごとにしか反映しない", () => {
    const { commits } = run(3, 60);
    const expected = (3 * 1000) / COMMIT_INTERVAL_MS;
    expect(commits).toBeLessThanOrEqual(expected + 1);
    // 60fps なら 180 回になるところを 1/6 に抑えている
    expect(commits).toBeLessThan(180 / 3);
  });

  it("間引いても進む速さは変わらない（溜めた分を捨てない）", () => {
    const { advanced, pending } = run(3, 60);
    expect(advanced + pending).toBeCloseTo(3 * 60, 6);
  });

  it("速度が変わっても実時間あたりの進み方は比例する", () => {
    const slow = run(2, 1);
    const fast = run(2, 3600);
    expect(slow.advanced + slow.pending).toBeCloseTo(2, 6);
    expect(fast.advanced + fast.pending).toBeCloseTo(2 * 3600, 6);
  });

  it("フレーム間隔が開いても MAX_DELTA_SECONDS で頭打ちにする", () => {
    const clock = createPlaybackClock();
    stepPlayback(clock, 0, 60);
    // 10 秒ぶん止まっていた想定
    const advance = stepPlayback(clock, 10_000, 60);
    expect(advance).toBe(MAX_DELTA_SECONDS * 60);
  });

  it("停止時にリセットすると溜めた分が持ち越されない", () => {
    const clock = createPlaybackClock();
    stepPlayback(clock, 0, 60);
    stepPlayback(clock, 16, 60);
    expect(clock.pending).toBeGreaterThan(0);
    resetPlaybackClock(clock);
    expect(clock.pending).toBe(0);
    expect(clock.lastTick).toBeNull();
  });
});
