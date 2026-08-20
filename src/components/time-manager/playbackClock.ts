/**
 * currentTime を毎フレーム更新すると、依存する TileLayer が 60fps で作り直される。
 * ボクセルの表示が変わるのは最短でもデータの刻みごとなので、この間隔で十分。
 */
export const COMMIT_INTERVAL_MS = 100;

/** タブ復帰などで間隔が開いたときに時間が飛ぶのを防ぐ上限 */
export const MAX_DELTA_SECONDS = 0.5;

export type PlaybackClock = {
  /** 前回フレームの performance.now()。null は再生開始直後 */
  lastTick: number | null;
  /** 間引いた間に溜めた地図時間(秒) */
  pending: number;
  lastCommit: number;
};

export function createPlaybackClock(): PlaybackClock {
  return { lastTick: null, pending: 0, lastCommit: 0 };
}

export function resetPlaybackClock(clock: PlaybackClock): void {
  clock.lastTick = null;
  clock.pending = 0;
}

/** 1フレーム進める。反映すべき地図時間(秒)を返す。間引いた回は null */
export function stepPlayback(
  clock: PlaybackClock,
  nowMs: number,
  speed: number,
): number | null {
  const last = clock.lastTick;
  clock.lastTick = nowMs;
  const delta =
    last === null ? 0 : Math.min((nowMs - last) / 1000, MAX_DELTA_SECONDS);
  clock.pending += delta * speed;

  if (clock.pending <= 0 || nowMs - clock.lastCommit < COMMIT_INTERVAL_MS) {
    return null;
  }
  const advance = clock.pending;
  clock.pending = 0;
  clock.lastCommit = nowMs;
  return advance;
}
