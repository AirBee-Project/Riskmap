/**
 * Kasane API の接続設定（環境変数から読み込み）。
 *
 *Viteプロキシを回避し、HTTP/2・H3の利用と同時接続6本制限の解除で高速化
 */
const apiUrl = (import.meta.env.VITE_KASANE_API_BASE_URL ?? "").replace(
  /\/+$/,
  "",
);

/**
 * 接続設定
 */
export const kasaneConfig = {
  baseUrl: apiUrl,
  username: import.meta.env.VITE_KASANE_USERNAME ?? "",
  password: import.meta.env.VITE_KASANE_PASSWORD ?? "",
} as const;

/**
 * チェック
 */
export function isKasaneConfigured(): boolean {
  return Boolean(apiUrl && kasaneConfig.username && kasaneConfig.password);
}

/** クエリの投げ先。タイル取得と時間範囲プローブの両方が使う */
export const KASANE_QUERY_URL = new URL(
  `${apiUrl}/query?format=rangeId`,
  self.location.href,
).toString();
