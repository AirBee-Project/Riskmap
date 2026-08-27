// 時間軸をどう区切るかの定義。純粋な計算だけで、通信も描画も含まない。

/** 時間軸の絞り込みに使う範囲。i は API が許す値のうち最小の 1 に固定する */
export type TimeRange = { start: number; end: number };

/**
 * 時間窓。総時間がいくら長くても1リクエストの重さを一定に保つための区切り。
 * 境界を WINDOW_SECONDS の倍数に固定することで、同じ窓ならタイルを使い回せる。
 */
export const WINDOW_SECONDS = 300;

export type TimeWindow = { index: number; start: number; end: number };

/** end を start+300 ではなく +299 にしているのは、隣の窓と1秒重ならないようにするため */
export function windowOfIndex(index: number): TimeWindow {
  const start = index * WINDOW_SECONDS;
  return { index, start, end: start + WINDOW_SECONDS - 1 };
}

/** 時刻が属する窓を返す */
export function windowAt(time: number): TimeWindow {
  return windowOfIndex(Math.floor(time / WINDOW_SECONDS));
}
