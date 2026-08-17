#!/usr/bin/env node
// `.trace/kasane-tiles.ndjson` (bun run dev:trace で蓄積) を読み、
// ステージ別統計・未計測(gap)比率・同時実行数を集計してレポートする。
// `bun run trace:analyze` で実行する。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TRACE_FILE = path.join(ROOT, ".trace", "kasane-tiles.ndjson");
const SUMMARY_FILE = path.join(ROOT, ".trace", "kasane-summary.json");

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
    count: sorted.length,
    meanMs: round(sum / sorted.length),
    medianMs: round(percentile(sorted, 0.5)),
    p95Ms: round(percentile(sorted, 0.95)),
    maxMs: round(sorted[sorted.length - 1]),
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

/** ステージ(id)別統計。gap/total は対象外 */
function computeStageStats(records) {
  const stageSamples = new Map();
  for (const r of records) {
    for (const e of r.entries) {
      if (e.kind !== "segment" && e.kind !== "mark") continue;
      if (!stageSamples.has(e.id)) stageSamples.set(e.id, []);
      stageSamples.get(e.id).push(e.durationMs);
    }
  }
  const stageStats = {};
  for (const [id, samples] of stageSamples) {
    stageStats[id] = summarizeSamples(samples);
  }
  return stageStats;
}

/** タイル毎の未計測(gap)時間・比率 */
function computePerTileGaps(records) {
  return records.map((r) => {
    const total = r.entries.find((e) => e.kind === "total")?.durationMs ?? 0;
    const gap = r.entries
      .filter((e) => e.kind === "gap")
      .reduce((s, e) => s + e.durationMs, 0);
    return {
      traceId: r.traceId,
      tile: r.tile,
      totalMs: total,
      gapMs: round(gap),
      gapRatioPercent: total > 0 ? round((gap / total) * 100) : 0,
    };
  });
}

/** trigger〜paint の区間をスイープラインで数え、同時実行数の時間配分を求める */
function computeConcurrency(records) {
  const t0 = Math.min(...records.map((r) => Date.parse(r.triggerAt)));
  const intervals = records.map((r) => {
    const start = Date.parse(r.triggerAt) - t0;
    const total = r.entries.find((e) => e.kind === "total")?.durationMs ?? 0;
    return { start, end: start + total };
  });
  const spanMs = Math.max(...intervals.map((i) => i.end), 0);

  const events = [];
  for (const iv of intervals) {
    events.push([iv.start, 1]);
    events.push([iv.end, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let cur = 0;
  let maxConcurrency = 0;
  const timeAtLevel = {};
  for (let i = 0; i < events.length; i++) {
    const [t, delta] = events[i];
    const next = events[i + 1];
    cur += delta;
    maxConcurrency = Math.max(maxConcurrency, cur);
    if (next) timeAtLevel[cur] = (timeAtLevel[cur] || 0) + (next[0] - t);
  }

  return { spanMs, maxConcurrency, timeAtLevel };
}

function analyze(records) {
  const stageStats = computeStageStats(records);
  const perTile = computePerTileGaps(records);
  const totalSum = perTile.reduce((s, r) => s + r.totalMs, 0);
  const gapSum = perTile.reduce((s, r) => s + r.gapMs, 0);
  const { spanMs, maxConcurrency, timeAtLevel } = computeConcurrency(records);

  return {
    stageStats,
    perTile,
    totalSum,
    gapSum,
    maxConcurrency,
    timeAtLevel,
    spanMs,
  };
}

function printReport(records, result) {
  const {
    stageStats,
    perTile,
    totalSum,
    gapSum,
    maxConcurrency,
    timeAtLevel,
    spanMs,
  } = result;

  console.log(
    `\n=== Kasane タイルトレース集計 (${records.length}件, 観測時間 ${round(spanMs / 1000)}秒) ===\n`,
  );

  console.log("--- ステージ別統計 (ms) ---");
  const stageRows = Object.entries(stageStats)
    .sort((a, b) => b[1].meanMs - a[1].meanMs)
    .map(([id, s]) => ({ id, ...s }));
  console.table(stageRows);

  console.log("--- 未計測区間(gap)の割合 ---");
  console.log(
    `全体: ${round(totalSum / 1000)}秒中 ${round(gapSum / 1000)}秒 (${round((gapSum / totalSum) * 100)}%) がどのステージにも属さない時間`,
  );

  const slowest = [...perTile]
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 10);
  console.log("\n--- 遅いタイル上位10件 ---");
  console.table(
    slowest.map((r) => ({
      tile: `${r.tile.z}/${r.tile.x}/${r.tile.y}`,
      totalMs: r.totalMs,
      gapMs: r.gapMs,
      gapRatio: `${r.gapRatioPercent}%`,
    })),
  );

  console.log("\n--- 同時実行数 (trigger〜paint が重なっていた本数) ---");
  console.log(`最大同時in-flight数: ${maxConcurrency}`);
  const levelRows = Object.keys(timeAtLevel)
    .map(Number)
    .sort((a, b) => a - b)
    .map((level) => ({
      concurrency: level,
      sharePercent: round((timeAtLevel[level] / spanMs) * 100),
    }));
  console.table(levelRows);
}

const records = loadRecords();
const result = analyze(records);
printReport(records, result);

const summary = {
  generatedAt: new Date().toISOString(),
  recordCount: records.length,
  spanMs: result.spanMs,
  stageStats: result.stageStats,
  maxConcurrency: result.maxConcurrency,
  timeAtConcurrencyLevelMs: result.timeAtLevel,
  gapTotalMs: round(result.gapSum),
  gapRatioPercent: round((result.gapSum / result.totalSum) * 100),
  slowestTiles: [...result.perTile]
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 20),
};
writeFileSync(SUMMARY_FILE, JSON.stringify(summary, null, 2));
console.log(
  `\n詳細は ${path.relative(ROOT, SUMMARY_FILE)} にも書き出しました。`,
);
