import {
  epochNow,
  mark,
  pushNetworkSegments,
  type Segment,
  traced,
} from "../tracing/tileTrace";
import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  type TileJobRequest,
  tileTransferables,
} from "./kasaneWorkerProtocol";
import { buildTileBinary, type RawResponse } from "./tileBinary";

/**
 * タイル1枚の fetch → JSON.parse → ジオメトリ計算 を Worker 内で完結させ、
 * 結果だけを Transferable で返す。メインスレッドは巨大な JSON を触らない。
 *
 * トレース計測: 新しいステップを追加する場合、計測したければ
 * `await traced(segments, "step_id", () => ...)` で包む(id は機械可読な英語キー)。
 * 包まなくても壊れない（tileTrace 側で "gap" として自動的に吸収される）。
 */

// パン中は同一URLへの同時fetchが多いため、Resource Timing のバッファが
// すぐ溢れて古いエントリが消えないよう広めに確保しておく
performance.setResourceTimingBufferSize?.(300);

const controllers = new Map<number, AbortController>();

function post(msg: KasaneWorkerOutput, transfer?: Transferable[]) {
  if (transfer) {
    self.postMessage(msg, { transfer });
  } else {
    self.postMessage(msg);
  }
}

async function runTileJob(jobId: number, req: TileJobRequest) {
  const controller = new AbortController();
  controllers.set(jobId, controller);

  const segments: Segment[] = [];
  mark(segments, "worker_received");

  try {
    const fetchStartRaw = performance.now();
    const fetchStart = epochNow();
    const res = await fetch(req.url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${req.token}`,
        "Content-Type": "application/json",
        traceparent: req.traceparent,
      },
      body: JSON.stringify(req.body),
    });
    const responseReceivedRaw = performance.now();
    const responseReceived = epochNow();

    if (!res.ok) {
      post({
        type: "TILE_ERROR",
        jobId,
        status: res.status,
        message: `Kasane API エラー (HTTP ${res.status})`,
      });
      return;
    }

    // DNS/TCP/TLS/TTFB の内訳が取れなければ、代わりに粒度の粗い1区間を積む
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

    // res.json() だと body 読み取りと JSON.parse を分離計測できないため手動で分ける
    const text = await traced(segments, "body_download", () => res.text());
    const json = await traced(
      segments,
      "json_parse",
      () => JSON.parse(text) as RawResponse,
    );
    const tile = await traced(segments, "decode", () =>
      buildTileBinary(json, req),
    );
    mark(segments, "worker_posted");

    post(
      { type: "TILE_RESULT", jobId, payload: tile, segments },
      tileTransferables(tile),
    );
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      post({ type: "TILE_ABORTED", jobId });
      return;
    }
    post({
      type: "TILE_ERROR",
      jobId,
      status: null,
      message: (error as Error).message,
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
};
