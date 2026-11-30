import { enableParallel } from "@airbee-project/spatial-id/collection";
import { SpatialIdMap } from "@airbee-project/spatial-id/collection/http";
import { Query } from "@airbee-project/spatial-id/query";
import { RangeId } from "@airbee-project/spatial-id/spatial-id";
import { buildTileQuery } from "../utils/sid/queryBuilder";
import { releaseBuffers } from "./bufferPool";
import {
  type SidWorkerInput,
  type SidWorkerOutput,
  type TileJobRequest,
  tileTransferables,
} from "./sidWorkerProtocol";
import { buildTileBinary } from "./tileBinary";

/**
 * タイル1枚のクエリ評価とジオメトリ生成を Worker 内で完結させ、結果だけを Transferable で返す。
 * 評価そのものは Wasm のスレッドプールが並列に走らせる。
 */

// コレクションや Query を作る前に呼ぶ必要がある。
// 並列に使えない環境（クロスオリジン分離なし）では false が返り、単一スレッドで動く
const parallelReady = enableParallel();

const controllers = new Map<number, AbortController>();

/** 開くたびにヘッダーを読み直し、取得済みのページも失うので、同じファイルは開いたものを使い回す */
const openedMaps = new Map<string, Promise<SpatialIdMap<number>>>();

function openMap(
  url: string,
  valueType: TileJobRequest["layers"][number]["valueType"],
) {
  let opened = openedMaps.get(url);
  if (!opened) {
    opened = SpatialIdMap.open(url, valueType);
    // 失敗を握ったままにせず、次回開き直せるようにする
    opened.catch(() => openedMaps.delete(url));
    openedMaps.set(url, opened);
  }
  return opened;
}

function post(msg: SidWorkerOutput, transfer?: Transferable[]) {
  if (transfer) {
    self.postMessage(msg, { transfer });
  } else {
    self.postMessage(msg);
  }
}

async function evaluateTile(req: TileJobRequest, signal: AbortSignal) {
  await parallelReady;
  const inputs = await Promise.all(
    req.layers.map(async (spec) => ({
      source: Query.from(await openMap(spec.url, spec.valueType)),
      spec,
    })),
  );
  const query = buildTileQuery(inputs, req.outputZoom);
  const entries = await query.get(RangeId.parse(req.tile), { signal });
  return buildTileBinary([...entries], req.heatmapDomain);
}

async function runTileJob(jobId: number, req: TileJobRequest) {
  const controller = new AbortController();
  controllers.set(jobId, controller);

  try {
    const tile = await evaluateTile(req, controller.signal);
    // 空タイルは共有の EMPTY_TILE なので、転送すると2枚目以降が detach 済みで失敗する
    post(
      { type: "TILE_RESULT", jobId, payload: tile },
      tile.count > 0 ? tileTransferables(tile) : undefined,
    );
  } catch (err) {
    if (controller.signal.aborted) {
      post({ type: "TILE_ABORTED", jobId });
      return;
    }
    console.error("[SidWorker] Uncaught Error processing tile:", err);
    post({
      type: "TILE_ERROR",
      jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    controllers.delete(jobId);
  }
}

self.onmessage = (e: MessageEvent<SidWorkerInput>) => {
  const msg = e.data;

  if (msg.type === "CANCEL") {
    controllers.get(msg.jobId)?.abort();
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
