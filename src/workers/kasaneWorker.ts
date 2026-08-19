import { tableFromIPC } from "apache-arrow";
import {
  epochNow,
  isTraceEnabled,
  mark,
  pushNetworkSegments,
  type Segment,
  traced,
} from "../tracing/tileTrace";
import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  type TileBinary,
  type TileJobRequest,
  tileTransferables,
} from "./kasaneWorkerProtocol";
import {
  buildTileBinary,
  buildTileBinaryFromArrow,
  type RawResponse,
  releaseBuffers,
} from "./tileBinary";

/**
 * タイル1枚の fetch → JSON.parse → ジオメトリ計算 を Worker 内で完結させ、
 * 結果だけを Transferable で返す。メインスレッドは巨大な JSON を触らない。
 * トレース計測の追加方法は docs/trace.md 参照。
 */

// パン中は同一URLへの同時fetchが多く、Resource Timingバッファがすぐ溢れるため広めに確保
performance.setResourceTimingBufferSize?.(300);

const controllers = new Map<number, AbortController>();

function post(msg: KasaneWorkerOutput, transfer?: Transferable[]) {
  if (transfer) {
    self.postMessage(msg, { transfer });
  } else {
    self.postMessage(msg);
  }
}

async function fetchAndParseTile(
  req: TileJobRequest,
  controller: AbortController,
  segments: Segment[],
): Promise<TileBinary | null> {
  const traceOn = isTraceEnabled();
  const fetchStartRaw = traceOn ? performance.now() : 0;
  const fetchStart = traceOn ? epochNow() : 0;
  const res = await fetch(req.url, {
    method: "POST",
    signal: controller.signal,
    headers: {
      Authorization: `Bearer ${req.token}`,
      "Content-Type": "application/json",
      Accept: "application/vnd.apache.arrow.stream, application/json",
      traceparent: req.traceparent,
    },
    body: JSON.stringify(req.body),
  });
  const responseReceivedRaw = traceOn ? performance.now() : 0;
  const responseReceived = traceOn ? epochNow() : 0;

  if (!res.ok) {
    const error = new Error(`Kasane API エラー (HTTP ${res.status})`);
    (error as Error & { status?: number }).status = res.status;
    throw error;
  }

  if (traceOn) {
    const gotNetworkDetail = pushNetworkSegments(
      segments,
      req.url,
      fetchStartRaw,
      responseReceivedRaw,
    );
    if (!gotNetworkDetail) {
      segments.push({
        id: "fetch_ttfb",
        start: fetchStart,
        end: responseReceived,
      });
    }
  }

  const contentType = res.headers.get("Content-Type") || "";
  let tile: TileBinary | null;
  if (contentType.startsWith("application/vnd.apache.arrow.stream")) {
    const buffer = await traced(segments, "body_download", () =>
      res.arrayBuffer(),
    );
    const table = await traced(segments, "arrow_parse", () =>
      tableFromIPC(buffer),
    );
    tile = await traced(segments, "decode", () =>
      buildTileBinaryFromArrow(table, req),
    );
  } else {
    const text = await traced(segments, "body_download", () => res.text());
    const json = await traced(
      segments,
      "json_parse",
      () => JSON.parse(text) as RawResponse,
    );
    tile = await traced(segments, "decode", () => buildTileBinary(json, req));
  }
  return tile;
}

async function runTileJob(jobId: number, req: TileJobRequest) {
  const controller = new AbortController();
  controllers.set(jobId, controller);

  const segments: Segment[] = [];
  mark(segments, "worker_received");

  try {
    const tile = await fetchAndParseTile(req, controller, segments);

    mark(segments, "worker_posted");
    if (segments.length > 0) {
      segments[segments.length - 1].end = performance.now();
    }

    post(
      { type: "TILE_RESULT", jobId, payload: tile, segments },
      tileTransferables(tile),
    );
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      post({ type: "TILE_ABORTED", jobId });
      return;
    }
    console.error("[KasaneWorker] Uncaught Error processing tile:", err);
    const status =
      err instanceof Error && "status" in err ? (err.status as number) : null;
    post({
      type: "TILE_ERROR",
      jobId,
      status,
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    controllers.delete(jobId);
  }
}

self.onmessage = (e: MessageEvent<KasaneWorkerInput>) => {
  const msg = e.data;

  if (msg.type === "CANCEL") {
    controllers.get(msg.jobId)?.abort();
    controllers.delete(msg.jobId);
    return;
  }

  if (msg.type === "FETCH_TILE") {
    // await しない。1つの Worker が複数タイルの通信を同時に待てるようにする
    void runTileJob(msg.jobId, msg.payload);
  }

  if (msg.type === "RELEASE_BUFFERS") {
    releaseBuffers(msg.buffers);
  }
};
