export type TileIndex = { x: number; y: number; z: number };

/** 名前付きの区間。id は安定した機械可読キー。start/end は epochNow() 基準(ms) */
export type Segment = {
  id: string;
  start: number;
  end: number;
  /** DNS/TCP/TLS/TTFBなど、ひとつの区間の内訳であることを示すグループ名 */
  group?: string;
};

/** performance.timeOrigin はコンテキスト毎に異なるが、epoch基準の絶対値なので加算すれば跨いで比較できる */
export function epochNow(): number {
  return performance.timeOrigin + performance.now();
}

function toEpoch(perfNowRelative: number): number {
  return performance.timeOrigin + perfNowRelative;
}

/** `bun run dev:trace`のときだけ true。`bun run dev` や本番では false */
export function isTraceEnabled(): boolean {
  return import.meta.env.DEV && __KASANE_TRACE__;
}

/** fn の実行時間を計測して segments に積む。無効時は計測せず fn をそのまま実行する */
export async function traced<T>(
  segments: Segment[],
  id: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (!isTraceEnabled()) return await fn();
  const start = epochNow();
  try {
    return await fn();
  } finally {
    segments.push({ id, start, end: epochNow() });
  }
}

/** 一瞬のタイミングを記録するマーカー（区間ではなく点）。前後の未計測区間を分けるために使う */
export function mark(segments: Segment[], id: string): void {
  if (!isTraceEnabled()) return;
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
 * 取れたら true を返す(呼び出し側はこの場合、粒度の粗い "fetch_ttfb" を別途積まない)。
 * 同一URLへの並行リクエストとの識別はベストエフォート(詳細: docs/trace.md)。
 */
export function pushNetworkSegments(
  segments: Segment[],
  url: string,
  startBound: number,
  endBound: number,
): boolean {
  if (!isTraceEnabled()) return false;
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

/** DeckGL の onAfterRender から呼ぶ。溜まっているタイルの paint 時刻を確定して出力する(詳細: docs/trace.md) */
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

/** segments を時系列に並べ、隙間を kind:"gap" として自動的に埋める */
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
    // 継続時間が実質0なら mark(瞬間)、それ以外は segment(traced実測)として扱う
    const kind = seg.end - seg.start > 0.05 ? "segment" : "mark";
    push(seg.id, kind, seg.start, seg.end, seg.group);
    cursor = Math.max(cursor, seg.end);
  }
  // 最後の計測点(resolved)から paint までは常に意味のある区間なので、gapではなく明示的に名前を付ける
  push("paint_wait", "segment", cursor, boundEnd);
  push("total", "total", boundStart, boundEnd);

  return entries;
}

function processTileTrace(trace: PendingTrace, paint: number): void {
  const { traceId, tileIndex, trigger, segments } = trace;
  const entries = buildTimeline(trigger, segments, paint);

  dumpTraceRecord({
    traceId,
    tile: tileIndex,
    triggerAt: new Date(trigger).toISOString(),
    entries,
  });
}

// devサーバーの /__kasane-trace ミドルウェアへPOSTするだけ。動いていなければ黙って無視する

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
