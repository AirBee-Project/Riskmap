import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const TRACE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".trace",
);
const TRACE_FILE = path.join(TRACE_DIR, "kasane-tiles.ndjson");
const STATS_FILE = path.join(TRACE_DIR, "kasane-stats.json");

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
  });
}

/**
 * `--mode trace` (= `bun run dev:trace` または `bun run dev -- --mode trace`) の
 * ときだけ有効化する。既定の `bun run dev` では一切動かない(ファイルも作らない)。
 * 有効時は devサーバー起動中、タイル毎のトレース結果(NDJSON)とステージ別統計を
 * 自動的に .trace/ に出力する。ブラウザ側 (src/tracing/tileTrace.ts) からのPOSTを
 * 受けて書き込むだけ。本番ビルドにはこのプラグインは含まれない(ビルド成果物に
 * vite.config.ts は同梱されない)。
 */
function kasaneTraceDumpPlugin(mode: string): Plugin {
  return {
    name: "kasane-trace-dump",
    async configureServer(server) {
      if (mode !== "trace") return;

      await mkdir(TRACE_DIR, { recursive: true });
      // devサーバー再起動のたびに前回分をリセットし、今回のセッションのログだけにする
      await writeFile(TRACE_FILE, "");
      await writeFile(STATS_FILE, "{}");

      server.middlewares.use("/__kasane-trace", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end();
          return;
        }
        readBody(req)
          .then((body) => appendFile(TRACE_FILE, `${body}\n`))
          .finally(() => {
            res.statusCode = 204;
            res.end();
          });
      });

      server.middlewares.use("/__kasane-trace-stats", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end();
          return;
        }
        readBody(req)
          .then((body) => writeFile(STATS_FILE, body))
          .finally(() => {
            res.statusCode = 204;
            res.end();
          });
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const kasaneTarget = env.VITE_KASANE_API_BASE_URL || "http://localhost:5173";

  return {
    // .env.trace のような専用ファイルを作らず、--mode trace からフラグを直接注入する
    define: {
      __KASANE_TRACE__: JSON.stringify(mode === "trace"),
    },
    plugins: [react(), kasaneTraceDumpPlugin(mode)],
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
