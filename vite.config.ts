import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const CROSS_ORIGIN_ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/** 配信元は CORS を許可していないので、同一オリジンの /sid から中継する */
function sidProxy(target: string) {
  const { origin, pathname } = new URL(target);
  return {
    "/sid": {
      target: origin,
      changeOrigin: true,
      rewrite: (path: string) =>
        path.replace(/^\/sid/, pathname.replace(/\/$/, "")),
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const sidTarget = env.VITE_SID_PROXY_TARGET || "https://s3.airbee.jp/public";
  const gaId = env.VITE_GA_ID;

  return {
    // 既定の 'iife' だと本番ビルドで Worker ごとに依存関係が丸ごと固められ、
    // devのネイティブESM（ブラウザ側でキャッシュ・共有される）と挙動が変わる。
    worker: {
      format: "es",
    },
    plugins: [
      react(),
      {
        name: "html-transform",
        transformIndexHtml(html) {
          if (!gaId) return html;
          return html.replace(
            "<!-- Google Analytics (GA4) -->",
            `<!-- Google Analytics (GA4) -->\n    <script async src="https://www.googletagmanager.com/gtag/js?id=${gaId}"></script>\n    <script>\n      window.dataLayer = window.dataLayer || [];\n      function gtag(){dataLayer.push(arguments);}\n      gtag('js', new Date());\n      gtag('config', '${gaId}');\n    </script>`,
          );
        },
      },
    ],
    // Wasm の並列実行（SharedArrayBuffer）にはクロスオリジン分離が要る
    server: { headers: CROSS_ORIGIN_ISOLATION, proxy: sidProxy(sidTarget) },
    preview: { headers: CROSS_ORIGIN_ISOLATION, proxy: sidProxy(sidTarget) },
    optimizeDeps: { exclude: ["@airbee-project/spatial-id"] },
  };
});
