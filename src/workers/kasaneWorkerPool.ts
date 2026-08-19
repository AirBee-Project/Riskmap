import { epochNow, isTraceEnabled, type Segment } from "../tracing/tileTrace";
import type {
  KasaneWorkerInput,
  KasaneWorkerOutput,
  TileBinary,
  TileJobRequest,
} from "./kasaneWorkerProtocol";

export type TileJobResult = { payload: TileBinary | null; segments: Segment[] };

export class KasaneHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "KasaneHttpError";
    this.status = status;
  }
}

type WorkerSlot = {
  id: number;
  worker: Worker;
  /** 未完了のジョブ数 */
  load: number;
};

type PendingJob = {
  resolve: (result: TileJobResult) => void;
  reject: (error: Error) => void;
  worker: WorkerSlot;
  onAbort?: () => void;
  signal?: AbortSignal;
  /** トレース無効時は計測する意味がないので作らない */
  dispatchSegment?: Segment;
};

function createWorker(): Worker {
  return new Worker(new URL("./kasaneWorker.ts", import.meta.url), {
    type: "module",
  });
}

/**
 * タイル取得ジョブを複数 Worker に振り分ける。
 * 通信は Worker 内で非同期に走るので、1つの Worker が同時に複数ジョブを抱えられる。
 */
export class KasaneWorkerPool {
  private readonly slots: WorkerSlot[];
  private readonly jobs = new Map<number, PendingJob>();
  private readonly tileWorkers = new WeakMap<TileBinary, number>();
  private nextJobId = 1;

  constructor(size: number) {
    this.slots = Array.from({ length: size }, (_, i) => {
      const slot: WorkerSlot = { id: i, worker: createWorker(), load: 0 };
      slot.worker.onmessage = (e: MessageEvent<KasaneWorkerOutput>) =>
        this.handleMessage(e.data, slot.id);
      return slot;
    });
  }

  getWorkerIdForTile(tile: TileBinary | null): number | undefined {
    if (!tile) return undefined;
    return this.tileWorkers.get(tile);
  }

  private handleMessage(msg: KasaneWorkerOutput, workerId: number) {
    const job = this.jobs.get(msg.jobId);
    if (!job) return;
    this.finish(msg.jobId, job);

    switch (msg.type) {
      case "TILE_RESULT": {
        if (msg.payload) {
          this.tileWorkers.set(msg.payload, workerId);
        }
        let segments: Segment[] = [];
        if (isTraceEnabled()) {
          const mainReceived = epochNow();
          segments = [
            ...(job.dispatchSegment ? [job.dispatchSegment] : []),
            ...msg.segments,
            { id: "main_received", start: mainReceived, end: mainReceived },
          ];
        }
        job.resolve({ payload: msg.payload, segments });
        break;
      }
      case "TILE_ABORTED":
        job.reject(new DOMException("Aborted", "AbortError"));
        break;
      case "TILE_ERROR":
        job.reject(
          msg.status === null
            ? new Error(msg.message)
            : new KasaneHttpError(msg.status, msg.message),
        );
        break;
    }
  }

  private finish(jobId: number, job: PendingJob) {
    this.jobs.delete(jobId);
    job.worker.load = Math.max(0, job.worker.load - 1);
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener("abort", job.onAbort);
    }
  }

  private leastLoadedSlot(): WorkerSlot {
    let best = this.slots[0];
    for (const slot of this.slots) {
      if (slot.load < best.load) best = slot;
    }
    return best;
  }

  run(payload: TileJobRequest, signal?: AbortSignal): Promise<TileJobResult> {
    return new Promise<TileJobResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }

      const jobId = this.nextJobId++;
      const slot = this.leastLoadedSlot();
      slot.load++;

      let dispatchSegment: Segment | undefined;
      if (isTraceEnabled()) {
        const dispatchAt = epochNow();
        dispatchSegment = {
          id: "dispatch",
          start: dispatchAt,
          end: dispatchAt,
        };
      }
      const job: PendingJob = {
        resolve,
        reject,
        worker: slot,
        signal,
        dispatchSegment,
      };

      if (signal) {
        job.onAbort = () => {
          const pending = this.jobs.get(jobId);
          if (!pending) return;
          this.finish(jobId, pending);
          // 通信中なら Worker 側の fetch も止める
          const cancel: KasaneWorkerInput = { type: "CANCEL", jobId };
          slot.worker.postMessage(cancel);
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", job.onAbort, { once: true });
      }

      this.jobs.set(jobId, job);

      const msg: KasaneWorkerInput = { type: "FETCH_TILE", jobId, payload };
      slot.worker.postMessage(msg);
    });
  }

  terminate() {
    for (const slot of this.slots) {
      slot.worker.terminate();
    }
    this.jobs.clear();
  }

  release(buffers: ArrayBuffer[], workerId?: number) {
    if (buffers.length === 0) return;
    const slot =
      workerId !== undefined
        ? this.slots.find((s) => s.id === workerId)
        : this.leastLoadedSlot();

    if (slot) {
      const msg: KasaneWorkerInput = { type: "RELEASE_BUFFERS", buffers };
      slot.worker.postMessage(msg, buffers);
    }
  }
}

const POOL_SIZE = Math.max(
  2,
  Math.min(8, (navigator.hardwareConcurrency ?? 4) - 1),
);

let pool: KasaneWorkerPool | null = null;

/** effect で作ると初回の getTileData がプール生成前に走りうるので、遅延生成の singleton */
export function getKasaneWorkerPool(): KasaneWorkerPool {
  if (!pool) {
    pool = new KasaneWorkerPool(POOL_SIZE);
  }
  return pool;
}
