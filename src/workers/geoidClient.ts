/**
 * ジオイド高計算Worker（geoidWorker.ts）のクライアント側ラッパ。
 * Workerは初回リクエスト時に遅延生成する（アプリ起動直後のタイル読み込みと
 * Worker起動を競合させないため）。
 */

type GeoidResponse = { id: number; height?: number; error?: string };
type PendingRequest = {
  resolve: (height: number) => void;
  reject: (error: Error) => void;
};

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, PendingRequest>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./geoidWorker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (e: MessageEvent<GeoidResponse>) => {
      const p = pending.get(e.data.id);
      if (p) {
        pending.delete(e.data.id);
        if (e.data.error) {
          p.reject(new Error(e.data.error));
        } else if (e.data.height !== undefined) {
          p.resolve(e.data.height);
        } else {
          p.reject(new Error("Invalid response from geoid worker"));
        }
      }
    };

    worker.onerror = (e) => {
      const error = new Error(
        e.message ? `Worker error: ${e.message}` : "Worker error",
      );
      for (const p of pending.values()) {
        p.reject(error);
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    };

    worker.onmessageerror = () => {
      const error = new Error("Worker message error");
      for (const p of pending.values()) {
        p.reject(error);
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

export function requestGeoidHeight(
  latitude: number,
  longitude: number,
): Promise<number> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, latitude, longitude });
  });
}
