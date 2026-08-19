#!/usr/bin/env node
// `.trace/kasane-tiles.ndjson` (bun run dev:trace で蓄積) を読み、
// ステージ別統計(gap・合計を含む)を集計してレポートする。
// `bun run trace:analyze` で実行する。

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TRACE_FILE = path.join(ROOT, ".trace", "kasane-tiles.ndjson");

/** ステージid → 表示ラベル(日本語)。キーの並び順=処理順として表示に使う。無いidはそのまま表示 */
const STAGE_LABELS = {
  auth: "認証(JWT)",
  dispatch: "Workerへ送信",
  worker_received: "Worker受信",
  dns_lookup: "DNS解決",
  tcp_connect: "TCP接続",
  tls_handshake: "TLSハンドシェイク",
  ttfb: "サーバ応答待ち(TTFB)",
  fetch_ttfb: "fetch(TTFB、内訳なし)",
  body_download: "ボディ受信",
  json_parse: "JSONパース",
  arrow_parse: "Arrowパース",
  decode: "デコード(TypedArray変換)",
  worker_posted: "Worker送信完了",
  main_received: "メイン受信",
  resolved: "Promise解決",
  paint_wait: "描画待ち(受信→paint)",
  gap: "未計測区間(gap)",
  total: "合計(trigger→paint)",
};
const STAGE_ORDER = Object.keys(STAGE_LABELS);

/** console.table の出力行を配列で取り出す(列幅の計算はNode任せにする) */
function captureTableLines(rows) {
  const chunks = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => {
    chunks.push(chunk);
    return true;
  };
  console.table(rows);
  process.stdout.write = original;
  return chunks.join("").split("\n").filter(Boolean);
}

/** lastLabel の行の直前に、ヘッダ区切りと同じ罫線を挿し込んで表示する */
function printTableWithBarAbove(rows, lastLabel) {
  const lines = captureTableLines(rows);
  const rowIndex = rows.findIndex((r) => r.ステージ === lastLabel);
  if (rowIndex === -1) {
    console.log(lines.join("\n"));
    return;
  }
  const headerSeparator = lines[2]; // ┌─┐ / ヘッダ行 / ├─┤ の3行目
  const lineIndex = 3 + rowIndex; // 罫線を挿す位置
  console.log(
    [
      ...lines.slice(0, lineIndex),
      headerSeparator,
      ...lines.slice(lineIndex),
    ].join("\n"),
  );
}

function round(n) {
  return Math.round(n * 100) / 100;
}

function percentile(sortedAsc, p) {
  const idx = Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * p));
  return sortedAsc[idx];
}

function summarizeSamples(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((s, v) => s + v, 0);
  return {
    件数: sorted.length,
    "平均(ms)": round(sum / sorted.length),
    "中央値(ms)": round(percentile(sorted, 0.5)),
    "p95(ms)": round(percentile(sorted, 0.95)),
    "最大(ms)": round(sorted[sorted.length - 1]),
  };
}

function loadRecords() {
  if (!existsSync(TRACE_FILE)) {
    console.error(`トレースファイルが見つかりません: ${TRACE_FILE}`);
    console.error(
      "`bun run dev:trace` で起動し、地図を操作してから再実行してください。",
    );
    process.exit(1);
  }
  const text = readFileSync(TRACE_FILE, "utf8").trim();
  if (!text) {
    console.error(
      "トレースファイルが空です。地図を操作してからもう一度実行してください。",
    );
    process.exit(1);
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * ステージ(id)別統計。実測時間を持つ segment に加え、gap(1タイルあたりの合計)と
 * total(trigger→paint)も同じ表に含める(markは常に0なので除外)。
 */
function computeStageStats(records) {
  const stageSamples = new Map();
  const addSample = (id, ms) => {
    if (!stageSamples.has(id)) stageSamples.set(id, []);
    stageSamples.get(id).push(ms);
  };

  for (const r of records) {
    let gapSum = 0;
    for (const e of r.entries) {
      if (e.kind === "segment") addSample(e.id, e.durationMs);
      else if (e.kind === "gap") gapSum += e.durationMs;
      else if (e.kind === "total") addSample("total", e.durationMs);
    }
    addSample("gap", gapSum);
  }

  const stageStats = new Map();
  for (const [id, samples] of stageSamples) {
    stageStats.set(id, summarizeSamples(samples));
  }
  return stageStats;
}

/** 各リクエストについて、trigger時点で他に何本in-flightだったか(同時実行数)を求める */
function computeConcurrencyAtTrigger(records) {
  const t0 = Math.min(...records.map((r) => Date.parse(r.triggerAt)));
  const intervals = records.map((r) => {
    const start = Date.parse(r.triggerAt) - t0;
    const total = r.entries.find((e) => e.kind === "total")?.durationMs ?? 0;
    return { start, end: start + total, totalMs: total };
  });

  return intervals.map((r) => {
    let concurrentAtStart = 0;
    for (const other of intervals) {
      if (other === r) continue;
      if (other.start <= r.start && other.end > r.start) concurrentAtStart++;
    }
    return { ...r, concurrentAtStart };
  });
}

function pearsonCorrelation(xs, ys) {
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den === 0 ? 0 : num / den;
}

/**
 * 「後発のリクエストほど遅い」= 輻輳(同時実行数の多さ)による遅延かどうかを見る。
 * trigger時点の同時実行数が多いリクエストほど自身の応答時間(total)が長いか。
 */
function printCongestionReport(records) {
  const withConcurrency = computeConcurrencyAtTrigger(records);

  const r = pearsonCorrelation(
    withConcurrency.map((x) => x.concurrentAtStart),
    withConcurrency.map((x) => x.totalMs),
  );
  console.log("--- 輻輳の兆候(同時実行数 vs 応答時間) ---");
  console.log(
    `相関係数(Pearson): ${round(r)}  ` +
      "(0.3以上で正の相関=同時実行数が多いほど遅い傾向、0付近なら無関係)",
  );

  const byLevel = new Map();
  for (const rec of withConcurrency) {
    if (!byLevel.has(rec.concurrentAtStart)) {
      byLevel.set(rec.concurrentAtStart, []);
    }
    byLevel.get(rec.concurrentAtStart).push(rec.totalMs);
  }
  const levelRows = [...byLevel.keys()]
    .sort((a, b) => a - b)
    .map((level) => {
      const vals = [...byLevel.get(level)].sort((a, b) => a - b);
      return {
        trigger時点の同時実行数: level,
        件数: vals.length,
        "平均(ms)": round(vals.reduce((s, v) => s + v, 0) / vals.length),
        "中央値(ms)": round(vals[Math.floor(vals.length / 2)]),
      };
    });
  console.table(levelRows);
}

function printReport(records) {
  console.log(`\n=== Kasane タイルトレース集計 (${records.length}件) ===\n`);

  console.log("--- ステージ別統計 ---");
  const stageStats = computeStageStats(records);
  const stageRows = [...stageStats.entries()]
    .sort((a, b) => STAGE_ORDER.indexOf(a[0]) - STAGE_ORDER.indexOf(b[0]))
    .map(([id, s]) => ({ ステージ: STAGE_LABELS[id] ?? id, ...s }));
  printTableWithBarAbove(stageRows, STAGE_LABELS.total);
  console.log();

  printCongestionReport(records);
}

const records = loadRecords();
printReport(records);
