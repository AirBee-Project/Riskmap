/**
 * Kasane API の接続設定（環境変数から読み込み）。
 *
 * Kasane 側は Access-Control-Allow-Origin: * を返す(要確認済み)ため、
 * dev/prod とも常に直接アクセスする。Viteのdevプロキシを介すとブラウザ↔Viteが
 * HTTP/1.1固定になり、Kasane本体が対応しているHTTP/2・HTTP/3(Alt-Svc: h3)の
 * 恩恵を受けられず、devとprodで通信の挙動が変わってしまうため。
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
