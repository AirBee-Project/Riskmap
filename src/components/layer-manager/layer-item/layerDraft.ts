// 文字列から数値に変換する関数や、入力途中の値を保持するための型定義などをまとめたファイル

import type { FalloffConfig } from "../../../stores/layerStore";
import { COLOR_SCALE_MAX, COLOR_SCALE_MIN } from "../../../stores/layerStore";

/** 入力途中の "" や "-" を保持したいので、数値ではなく文字列で持つ */
export type FalloffDraft = Record<keyof FalloffConfig, string>;

/** 空欄や数値にならない入力は fallback に倒す */
export function toNumber(text: string, fallback: number): number {
  if (text.trim() === "") return fallback;
  const parsed = Number(text);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/** カラースケールの定義域に収める */
export function clampScale(value: number): number {
  return Math.max(COLOR_SCALE_MIN, Math.min(COLOR_SCALE_MAX, value));
}
