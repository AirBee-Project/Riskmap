/**
 * ジオイド高計算Worker（geoidWorker.ts）のクライアント側ラッパ。
 * Workerは初回リクエスト時に遅延生成する（アプリ起動直後のタイル読み込みと
 * Worker起動を競合させないため）。
 */

type GeoidResponse = { id: number; height: number };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (height: number) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./geoidWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e: MessageEvent<GeoidResponse>) => {
      const resolve = pending.get(e.data.id);
      if (resolve) {
        pending.delete(e.data.id);
        resolve(e.data.height);
      }
    };
  }
  return worker;
}

export function requestGeoidHeight(
  latitude: number,
  longitude: number,
): Promise<number> {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    getWorker().postMessage({ id, latitude, longitude });
  });
}
