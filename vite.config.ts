import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const TRACE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".trace",
);
const TRACE_FILE = path.join(TRACE_DIR, "kasane-tiles.ndjson");

const SHOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".shots",
);

/** 開発時のみ。ブラウザが撮った画面のPNGを .shots/ に保存する */
function screenshotDumpPlugin(): Plugin {
  return {
    name: "kasane-screenshot-dump",
    configureServer(server) {
      mkdirSync(SHOT_DIR, { recursive: true });
      server.middlewares.use("/__shot", async (req, res) => {
        if (req.method !== "POST") return res.writeHead(405).end();
        try {
          const body = await text(req);
          const { name, dataUrl } = JSON.parse(body);
          const base64 = String(dataUrl).split(",")[1] ?? "";
          const file = path.join(
            SHOT_DIR,
            `${String(name).replace(/[^\w.-]/g, "_")}.png`,
          );
          writeFileSync(file, Buffer.from(base64, "base64"));
          res.writeHead(200, { "Content-Type": "text/plain" }).end(file);
        } catch (e) {
          res.writeHead(500).end(String(e));
        }
      });
    },
  };
}

/**
 * `bun run dev:trace`時のみ動作。ブラウザからのトレースPOSTを受け、.trace/ に出力する開発用プラグイン
 */
function kasaneTraceDumpPlugin(mode: string): Plugin {
  return {
    name: "kasane-trace-dump",
    configureServer(server) {
      if (mode !== "trace") return;

      mkdirSync(TRACE_DIR, { recursive: true });
      // devサーバー再起動のたびに前回分をリセットし、今回のセッションのログだけにする
      writeFileSync(TRACE_FILE, "");

      server.middlewares.use("/__kasane-trace", async (req, res) => {
        if (req.method !== "POST") return res.writeHead(405).end();
        try {
          appendFileSync(TRACE_FILE, `${await text(req)}\n`);
        } catch (e) {
          console.error(e);
        } finally {
          res.writeHead(204).end();
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const kasaneTarget = env.VITE_KASANE_API_BASE_URL || "http://localhost:5173";
  const gaId = env.VITE_GA_ID;

  return {
    define: {
      __KASANE_TRACE__: JSON.stringify(mode === "trace"),
    },
    plugins: [
      react(),
      kasaneTraceDumpPlugin(mode),
      screenshotDumpPlugin(),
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
    server: {
      proxy: {
        "/kasane": {
          target: kasaneTarget,
          changeOrigin: true,
          rewrite: (path: string) => path.replace(/^\/kasane/, ""),
        },
      },
    },
  };
});
