import { KasaneClient, RangeId } from "@airbee-project/kasane-client";
import { kasaneConfig } from "../api/kasane/config";
import {
  epochNow,
  isTraceEnabled,
  mark,
  type Segment,
  traced,
} from "../tracing/tileTrace";
import { astToQueryBuilder } from "../utils/kasane/queryBuilder";
import { releaseBuffers } from "./bufferPool";
import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  type TileBinary,
  type TileJobRequest,
  tileTransferables,
} from "./kasaneWorkerProtocol";
import {
  buildTileBinary,
  type RawResponse,
  type RawSpatialId,
} from "./tileBinary";

/**
 * タイル1枚の gRPC query → ジオメトリ計算 を Worker 内で完結させ、
 * 結果だけを Transferable で返す。メインスレッドは巨大なデータを触らない。
 */

// パン中は同一URLへの同時通信が多く、Resource Timingバッファがすぐ溢れるため広めに確保
performance.setResourceTimingBufferSize?.(300);

const controllers = new Map<number, AbortController>();

let workerClient: KasaneClient | null = null;

function getWorkerClient(baseUrl: string, token: string): KasaneClient {
  if (!workerClient) {
    workerClient = new (
      KasaneClient as unknown as new (
        servers: string[],
      ) => KasaneClient
    )([baseUrl || kasaneConfig.baseUrl]);
  }
  (workerClient as unknown as { token?: string }).token = token;
  return workerClient;
}

function post(msg: KasaneWorkerOutput, transfer?: Transferable[]) {
  if (transfer) {
    self.postMessage(msg, { transfer });
  } else {
    self.postMessage(msg);
  }
}

async function executeWithRetry(
  client: KasaneClient,
  qb: ReturnType<typeof astToQueryBuilder>,
  targetId: RangeId,
  valueType: "text" | "int" | "boolean" | "enum" | "presence" | undefined,
  controller: AbortController,
): Promise<Map<unknown, RangeId[]>> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= 3; attempt++) {
    if (controller.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    try {
      const stream = client.query(qb, targetId, {
        format: "rangeId",
        valueType,
      });
      return (await stream.toDictionaryMap()) as Map<unknown, RangeId[]>;
    } catch (err) {
      lastError = err;
      if (controller.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (attempt < 3) {
        const delay = (attempt + 1) * 200 + Math.random() * 100;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

function dictMapToRawResponse(dictMap: Map<unknown, RangeId[]>): RawResponse {
  const dictionary: unknown[] = [];
  const data: { valueRef: number; spatialIds: RawSpatialId[] }[] = [];

  for (const [val, ids] of dictMap.entries()) {
    const valueRef = dictionary.length;
    dictionary.push(typeof val === "bigint" ? Number(val) : val);
    const sids: RawSpatialId[] = [];
    for (const id of ids) {
      sids.push({
        z: id.z,
        f: id.f,
        x: id.x,
        y: id.y,
        i: id.isWholeTime() ? undefined : id.interval?.seconds(),
        t: id.isWholeTime() ? undefined : id.t,
      });
    }
    data.push({ valueRef, spatialIds: sids });
  }

  return { dictionary, data };
}

async function fetchAndParseTile(
  req: TileJobRequest,
  controller: AbortController,
  segments: Segment[],
): Promise<TileBinary> {
  const traceOn = isTraceEnabled();
  const fetchStart = traceOn ? epochNow() : 0;

  const client = getWorkerClient(req.url, req.token);

  const body = req.body as {
    spatial_ids: Array<{
      z: number;
      f: [number, number];
      x: [number, number];
      y: [number, number];
      i?: number;
      t?: [number, number];
    }>;
    query: unknown;
    value_type?: unknown;
  };

  const qb = astToQueryBuilder(body.query);
  const rawSid = body.spatial_ids[0];
  const baseRangeId = RangeId.createUnchecked(
    rawSid.z,
    rawSid.f,
    rawSid.x,
    rawSid.y,
  );
  const targetId =
    rawSid.t && rawSid.i !== undefined
      ? baseRangeId.withTime(rawSid.i, rawSid.t)
      : baseRangeId;

  const valueType = body.value_type
    ? (String(body.value_type).toLowerCase() as
        | "text"
        | "int"
        | "boolean"
        | "enum"
        | "presence")
    : undefined;

  const dictMap = await executeWithRetry(
    client,
    qb,
    targetId,
    valueType,
    controller,
  );
  const responseReceived = traceOn ? epochNow() : 0;

  if (traceOn) {
    segments.push({
      id: "fetch_ttfb",
      start: fetchStart,
      end: responseReceived,
    });
  }

  const rawResponse = await traced(segments, "json_parse", () =>
    dictMapToRawResponse(dictMap),
  );

  return traced(segments, "decode", () => buildTileBinary(rawResponse, req));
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
    if (
      (err instanceof Error && err.name === "AbortError") ||
      (err instanceof DOMException && err.name === "AbortError")
    ) {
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
