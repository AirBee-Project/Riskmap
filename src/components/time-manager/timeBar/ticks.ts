// 目盛りの刻み幅とラベル。表示範囲の広さだけで決まる純粋な計算。

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const MONTH = 2628000;
const YEAR = 31536000;

/**
 * 表示範囲に対して目盛りが密になりすぎない刻み幅(秒)を選ぶ。
 * 広い順に判定し、最初に当たったものを使う。
 */
export function getTickInterval(viewDuration: number): number {
  if (viewDuration > YEAR * 5) return YEAR;
  if (viewDuration > YEAR) return MONTH * 3;
  if (viewDuration > MONTH * 2) return MONTH;
  if (viewDuration > DAY * 10) return DAY * 5;
  if (viewDuration > DAY * 2) return DAY;
  if (viewDuration > HOUR * 12) return HOUR * 6;
  if (viewDuration > HOUR * 2) return HOUR;
  return MINUTE * 10;
}

/** 刻み幅に応じて粒度を変える。年単位の目盛りに時刻を出しても読めないため */
export function formatTickLabel(
  timestamp: number,
  tickInterval: number,
): string {
  const date = new Date(timestamp * 1000);
  if (tickInterval >= YEAR) {
    return `${date.getFullYear()}年`;
  }
  if (tickInterval >= DAY) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return `${date.getHours()}:${date.getMinutes().toString().padStart(2, "0")}`;
}
