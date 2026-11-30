import type {
  SidWorkerInput,
  SidWorkerOutput,
  TileBinary,
  TileJobRequest,
} from "./sidWorkerProtocol";

type PendingJob = {
  resolve: (tile: TileBinary) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

/**
 * タイル評価を受け持つ Worker への窓口。
 * 並列化は Worker 内の Wasm スレッドプールが担うので、Worker 自体は1つだけ立てる。
 * 1つの Worker が同時に複数ジョブを抱えられる。
 */
export class SidWorkerClient {
  private readonly worker = new Worker(
    new URL("./sidWorker.ts", import.meta.url),
    { type: "module" },
  );
  private readonly jobs = new Map<number, PendingJob>();
  private nextJobId = 1;

  constructor() {
    this.worker.onmessage = (e: MessageEvent<SidWorkerOutput>) =>
      this.handleMessage(e.data);
  }

  private handleMessage(msg: SidWorkerOutput) {
    const job = this.jobs.get(msg.jobId);
    if (!job) return;
    this.finish(msg.jobId, job);

    switch (msg.type) {
      case "TILE_RESULT":
        job.resolve(msg.payload);
        break;
      case "TILE_ABORTED":
        job.reject(new DOMException("Aborted", "AbortError"));
        break;
      case "TILE_ERROR":
        job.reject(new Error(msg.message));
        break;
    }
  }

  private finish(jobId: number, job: PendingJob) {
    this.jobs.delete(jobId);
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener("abort", job.onAbort);
    }
  }

  run(payload: TileJobRequest, signal?: AbortSignal): Promise<TileBinary> {
    return new Promise<TileBinary>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }

      const jobId = this.nextJobId++;
      const job: PendingJob = { resolve, reject, signal };

      if (signal) {
        job.onAbort = () => {
          const pending = this.jobs.get(jobId);
          if (!pending) return;
          this.finish(jobId, pending);
          // 評価中なら Worker 側のクエリも止める
          const cancel: SidWorkerInput = { type: "CANCEL", jobId };
          this.worker.postMessage(cancel);
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", job.onAbort, { once: true });
      }

      this.jobs.set(jobId, job);
      const msg: SidWorkerInput = { type: "FETCH_TILE", jobId, payload };
      this.worker.postMessage(msg);
    });
  }

  /** 描画で使い終えたバッファを Worker のプールへ戻す */
  release(buffers: ArrayBuffer[]) {
    if (buffers.length === 0) return;
    const msg: SidWorkerInput = { type: "RELEASE_BUFFERS", buffers };
    this.worker.postMessage(msg, buffers);
  }
}

let client: SidWorkerClient | null = null;

/** effect で作ると初回の getTileData が生成前に走りうるので、遅延生成の singleton */
export function getSidWorkerClient(): SidWorkerClient {
  if (!client) {
    client = new SidWorkerClient();
  }
  return client;
}
