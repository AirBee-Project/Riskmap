export type TileIndex = { x: number; y: number; z: number };

/** 名前付きの区間。id は安定した機械可読キー（英語・スペース/記号なし）。
 *  start/end は epoch ms (epochNow() 基準)。
 *  始点と終点(trigger/paint)だけを固定し、途中の内訳はこの配列に積まれたものを
 *  そのまま時系列に並べて自動的に組み立てる。区間が増減・順番が変わっても
 *  集計側(buildTimeline)の変更は不要。 */
export type Segment = {
  id: string;
  start: number;
  end: number;
  /** DNS/TCP/TLS/TTFB のようにひとつの区間の内訳であることを示す任意のグループ名 */
  group?: string;
};

/** performance.timeOrigin はコンテキスト(メインスレッド/Worker)ごとに異なるが、
 *  UNIX epoch 基準の絶対値なので加算すれば両者を跨いで直接比較できる */
export function epochNow(): number {
  return performance.timeOrigin + performance.now();
}

function toEpoch(perfNowRelative: number): number {
  return performance.timeOrigin + perfNowRelative;
}

/** fn の実行時間を計測して segments に積む。fn の中身が変わっても呼び出し側は変更不要 */
export async function traced<T>(
  segments: Segment[],
  id: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const start = epochNow();
  try {
    return await fn();
  } finally {
    segments.push({ id, start, end: epochNow() });
  }
}

/** 一瞬のタイミングを記録するマーカー（区間ではなく点）。前後の未計測区間を分けるために使う */
export function mark(segments: Segment[], id: string): void {
  const t = epochNow();
  segments.push({ id, start: t, end: t });
}

export function generateTraceparent(): {
  traceparent: string;
  traceId: string;
} {
  const traceId = randomHex(16);
  const spanId = randomHex(8);
  return { traceparent: `00-${traceId}-${spanId}-01`, traceId };
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Resource Timing API から fetch の DNS/TCP/TLS/TTFB 内訳を segments に積む。
 * 取得できた場合 true を返す（呼び出し側はこの場合、粒度の粗い "fetch_ttfb" 区間を別途積まない）。
 *
 * 同一 URL への並行リクエストと区別するため、自前で計測した [startBound, endBound]
 * （呼び出し元と同じコンテキストの performance.now() 基準）に収まるエントリだけを見る。
 * Worker はタイル毎に同じ URL (POST /query) へ複数同時 fetch し得るため完全な保証はできないベストエフォート。
 * cross-origin で Timing-Allow-Origin が無い場合は false を返す。
 */
export function pushNetworkSegments(
  segments: Segment[],
  url: string,
  startBound: number,
  endBound: number,
): boolean {
  const entries = performance
    .getEntriesByType("resource")
    .filter(
      (e): e is PerformanceResourceTiming =>
        e.name === url &&
        e.startTime >= startBound - 1 &&
        e.startTime <= endBound + 1,
    );
  if (entries.length === 0) return false;

  const entry = entries.reduce((closest, e) =>
    Math.abs(e.startTime - startBound) <
    Math.abs(closest.startTime - startBound)
      ? e
      : closest,
  );

  if (entry.responseStart === 0 && entry.requestStart === 0) return false;

  let pushed = false;
  if (entry.domainLookupEnd > entry.domainLookupStart) {
    segments.push({
      id: "dns_lookup",
      group: "network",
      start: toEpoch(entry.domainLookupStart),
      end: toEpoch(entry.domainLookupEnd),
    });
    pushed = true;
  }
  if (entry.connectEnd > entry.connectStart) {
    segments.push({
      id: "tcp_connect",
      group: "network",
      start: toEpoch(entry.connectStart),
      end: toEpoch(entry.connectEnd),
    });
    pushed = true;
  }
  if (
    entry.secureConnectionStart > 0 &&
    entry.connectEnd > entry.secureConnectionStart
  ) {
    segments.push({
      id: "tls_handshake",
      group: "network",
      start: toEpoch(entry.secureConnectionStart),
      end: toEpoch(entry.connectEnd),
    });
    pushed = true;
  }
  if (entry.responseStart > entry.requestStart) {
    segments.push({
      id: "ttfb",
      group: "network",
      start: toEpoch(entry.requestStart),
      end: toEpoch(entry.responseStart),
    });
    pushed = true;
  }
  return pushed;
}

type PendingTrace = {
  traceId: string;
  tileIndex: TileIndex;
  trigger: number;
  segments: Segment[];
};

const pending: PendingTrace[] = [];

/** `bun run dev:trace` (`vite --mode trace`) のときだけ true。既定の `bun run dev` では false */
function isTraceEnabled(): boolean {
  return import.meta.env.DEV && __KASANE_TRACE__;
}

/**
 * fetch/decode 完了時点で呼ぶ。paint 時刻はまだ確定していないので、
 * 実際の出力は次の flushPendingPaints まで保留する。
 */
export function registerPendingPaint(
  traceId: string,
  tileIndex: TileIndex,
  trigger: number,
  segments: Segment[],
): void {
  if (!isTraceEnabled()) return;
  pending.push({ traceId, tileIndex, trigger, segments });
}

/**
 * DeckGL の onAfterRender から呼ぶ。溜まっているタイルの paint 時刻を確定して出力する。
 *
 * onAfterRender は deck.gl が GPU に描画コマンドを発行した直後に呼ばれるコールバックで、
 * 「そのタイルを含むフレームが描画キューに載った時刻」を正確に示す（getTileData の Promise 解決
 * から Tileset2D.onTileLoad → TileLayer.setNeedsUpdate() まで同一マイクロタスク内で同期的に
 * つながっており、フレームの取りこぼしはない）。ただし GPU コマンド発行と実際の画面表示(ラスタライズ
 * 完了・合成)の間には非同期のズレがあり、そこまでは計測できていない点に注意。
 */
export function flushPendingPaints(): void {
  if (pending.length === 0) return;
  const paint = epochNow();
  for (const trace of pending) {
    processTileTrace(trace, paint);
  }
  pending.length = 0;
}

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}

/** 機械可読なタイムライン1行。id は "gap"/"total" を含め常に安定したキー */
export type TimelineEntry = {
  id: string;
  kind: "segment" | "mark" | "gap" | "total";
  group?: string;
  /** trigger からの相対オフセット(ms)。絶対epochではなくタイル毎に0始まりなので比較しやすい */
  startMs: number;
  endMs: number;
  durationMs: number;
};

/**
 * 始点(boundStart)と終点(boundEnd)だけを固定し、間は渡された segments を時系列に並べて
 * 自動的に組み立てる。segments が増減・順番が変わってもここは変更不要。
 * segments 同士の隙間は kind:"gap" として自動的に埋める。
 */
function buildTimeline(
  boundStart: number,
  segments: Segment[],
  boundEnd: number,
): TimelineEntry[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const entries: TimelineEntry[] = [];
  let cursor = boundStart;

  const push = (
    id: string,
    kind: TimelineEntry["kind"],
    start: number,
    end: number,
    group?: string,
  ) => {
    entries.push({
      id,
      kind,
      group,
      startMs: round(start - boundStart),
      endMs: round(end - boundStart),
      durationMs: round(end - start),
    });
  };

  for (const seg of sorted) {
    if (seg.start > cursor + 0.05) {
      push("gap", "gap", cursor, seg.start);
    }
    push(seg.id, seg.group ? "segment" : "mark", seg.start, seg.end, seg.group);
    cursor = Math.max(cursor, seg.end);
  }
  if (boundEnd > cursor + 0.05) {
    push("gap", "gap", cursor, boundEnd);
  }
  push("total", "total", boundStart, boundEnd);

  return entries;
}

/** Console 表示用のラベル。ファイル出力(machine-readable)には使わない */
const DISPLAY_LABELS: Record<string, string> = {
  auth: "auth (JWTキャッシュ確認/取得)",
  dispatch: "dispatch (main→worker)",
  worker_received: "worker received",
  dns_lookup: "DNS lookup",
  tcp_connect: "TCP connect",
  tls_handshake: "TLS handshake",
  ttfb: "サーバ応答待ち (TTFB)",
  fetch_ttfb: "fetch (TTFB, ネットワーク+サーバ応答)",
  body_download: "body download",
  json_parse: "JSON.parse",
  decode: "decode (JSON→TypedArray)",
  worker_posted: "worker posted",
  main_received: "main受信",
  resolved: "resolved",
  gap: "(未計測区間)",
  total: "── total (trigger → paint)",
};

function logToConsole(
  traceId: string,
  tileIndex: TileIndex,
  entries: TimelineEntry[],
): void {
  const total = entries.find((e) => e.kind === "total");
  const rows = entries.map((e) => ({
    stage: (e.group ? "  ↳ " : "") + (DISPLAY_LABELS[e.id] ?? e.id),
    ms: e.durationMs,
  }));

  console.groupCollapsed(
    `kasane tile ${tileIndex.z}/${tileIndex.x}/${tileIndex.y}  trace=${traceId}  ${total?.durationMs ?? "?"}ms`,
  );
  console.table(rows);
  console.groupEnd();
}

function processTileTrace(trace: PendingTrace, paint: number): void {
  const { traceId, tileIndex, trigger, segments } = trace;
  const entries = buildTimeline(trigger, segments, paint);

  logToConsole(traceId, tileIndex, entries);

  dumpTraceRecord({
    traceId,
    tile: tileIndex,
    triggerAt: new Date(trigger).toISOString(),
    entries,
  });
  recordStageSamples(entries);
}

// --- ファイル出力（開発サーバーの /__kasane-trace* ミドルウェアへPOSTするだけ。
//     dev サーバーが動いていなければ fetch が失敗するので黙って無視する） ---

type TraceRecord = {
  traceId: string;
  tile: TileIndex;
  triggerAt: string;
  entries: TimelineEntry[];
};

function dumpTraceRecord(record: TraceRecord): void {
  fetch("/__kasane-trace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record),
    keepalive: true,
  }).catch(() => {});
}

const STATS_FLUSH_INTERVAL = 10;
const stageSamples = new Map<string, number[]>();
let tilesSinceStatsFlush = 0;

function recordStageSamples(entries: TimelineEntry[]): void {
  for (const entry of entries) {
    if (entry.kind !== "segment" && entry.kind !== "mark") continue;
    let samples = stageSamples.get(entry.id);
    if (!samples) {
      samples = [];
      stageSamples.set(entry.id, samples);
    }
    samples.push(entry.durationMs);
    if (samples.length > 1000) samples.shift(); // メモリリーク防止のため最大保持数を制限
  }

  tilesSinceStatsFlush++;
  if (tilesSinceStatsFlush >= STATS_FLUSH_INTERVAL) {
    tilesSinceStatsFlush = 0;
    dumpStats();
  }
}

function percentile(sortedAsc: number[], p: number): number {
  const idx = Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * p));
  return sortedAsc[idx];
}

/** id ごとの count/mean/median/p95/max を .trace/kasane-stats.json に書き出す */
function dumpStats(): void {
  const stats: Record<
    string,
    {
      count: number;
      meanMs: number;
      medianMs: number;
      p95Ms: number;
      maxMs: number;
    }
  > = {};

  for (const [id, samples] of stageSamples) {
    const sorted = [...samples].sort((a, b) => a - b);
    stats[id] = {
      count: sorted.length,
      meanMs: round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length),
      medianMs: round(percentile(sorted, 0.5)),
      p95Ms: round(percentile(sorted, 0.95)),
      maxMs: round(sorted[sorted.length - 1]),
    };
  }

  fetch("/__kasane-trace-stats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(stats, null, 2),
    keepalive: true,
  }).catch(() => {});
}
