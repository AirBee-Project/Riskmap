import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  type TileJobRequest,
  tileTransferables,
} from "./kasaneWorkerProtocol";
import {
  buildTileBinary,
  type RawResponse,
  releaseBuffers,
} from "./tileBinary";

/**
 * タイル1枚の fetch → JSON.parse → ジオメトリ計算 を Worker 内で完結させ、
 * 結果だけを Transferable で返す。メインスレッドは巨大な JSON を触らない。
 */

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

  try {
    const res = await fetch(req.url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${req.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });

    if (!res.ok) {
      post({
        type: "TILE_ERROR",
        jobId,
        status: res.status,
        message: `Kasane API エラー (HTTP ${res.status})`,
      });
      return;
    }

    const json = (await res.json()) as RawResponse;
    const tile = buildTileBinary(json, req);
    post(
      { type: "TILE_RESULT", jobId, payload: tile },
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

  if (msg.type === "RELEASE_BUFFERS") {
    releaseBuffers(msg.buffers);
  }
};
