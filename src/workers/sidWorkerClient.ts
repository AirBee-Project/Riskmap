import type { Layer } from "../stores/layerStore";
import type { VoxelTile } from "./voxelTile";

export type TileRequest = { layers: Layer[]; x: number; y: number; z: number };

export type SidWorkerRequest =
  | ({ type: "tile"; id: number } & TileRequest)
  | { type: "cancel"; id: number };

export type SidWorkerResponse =
  | { id: number; tile: VoxelTile }
  | { id: number; error: string };

type Job = { resolve: (tile: VoxelTile) => void; reject: (e: Error) => void };

/**
 * タイル評価を受け持つ Worker への窓口。
 * Worker を分けるとページのキャッシュも分かれて読み直しが増えるので、1つだけ立てて Wasm のスレッドプールで並列にする。
 */
export class SidWorkerClient {
  /** TileLayer が最初の getTileData を呼ぶより前に用意しておく */
  static readonly shared = new SidWorkerClient();

  private readonly worker = new Worker(
    new URL("./sidWorker.ts", import.meta.url),
    { type: "module" },
  );
  private readonly jobs = new Map<number, Job>();
  private nextId = 0;

  private constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<SidWorkerResponse>) => {
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      if ("tile" in data) job?.resolve(data.tile);
      else job?.reject(new Error(data.error));
    };
  }

  fetchTile(request: TileRequest, signal?: AbortSignal): Promise<VoxelTile> {
    const id = this.nextId++;
    return new Promise<VoxelTile>((resolve, reject) => {
      signal?.throwIfAborted();
      const onAbort = () => {
        this.jobs.delete(id);
        this.post({ type: "cancel", id });
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const settle = () => signal?.removeEventListener("abort", onAbort);
      this.jobs.set(id, {
        resolve: (tile) => {
          settle();
          resolve(tile);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
      });
      this.post({ type: "tile", id, ...request });
    });
  }

  private post(request: SidWorkerRequest) {
    this.worker.postMessage(request);
  }
}
