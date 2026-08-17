import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const TRACE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".trace",
);
const TRACE_FILE = path.join(TRACE_DIR, "kasane-tiles.ndjson");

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
  return {
    define: {
      __KASANE_TRACE__: JSON.stringify(mode === "trace"),
    },
    plugins: [react(), kasaneTraceDumpPlugin(mode)],
  };
});
