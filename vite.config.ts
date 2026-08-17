import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const TRACE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".trace",
);
const TRACE_FILE = path.join(TRACE_DIR, "kasane-tiles.ndjson");
const STATS_FILE = path.join(TRACE_DIR, "kasane-stats.json");

let traceWriteQueue = Promise.resolve();
let statsWriteQueue = Promise.resolve();

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

/**
 * `bun run dev:trace`時のみ動作。ブラウザからのトレースPOSTを受け、.trace/ に出力する開発用プラグイン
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
          .then((body) => {
            traceWriteQueue = traceWriteQueue
              .then(() => appendFile(TRACE_FILE, `${body}\n`))
              .catch(console.error);
          })
          .catch(console.error)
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
          .then((body) => {
            statsWriteQueue = statsWriteQueue
              .then(() => writeFile(STATS_FILE, body))
              .catch(console.error);
          })
          .catch(console.error)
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
  return {
    define: {
      __KASANE_TRACE__: JSON.stringify(mode === "trace"),
    },
    plugins: [react(), kasaneTraceDumpPlugin(mode)],
  };
});
