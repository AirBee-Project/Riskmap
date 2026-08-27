// ArrayBuffer の使い回し。タイルは1枚ごとに数MBの TypedArray を作るので、
// 毎回 new すると GC が追いつかず描画がカクつく。
// 空間IDの falloff とは無関係で、こちらは純粋にメモリの話。

/** Worker 1つあたりの保持上限。超えた分はプールせず GC に任せる */
const MAX_POOL_BYTES = 50 * 1024 * 1024;

/** バケットサイズ(2の冪) → 空きバッファ */
const bufferPool = new Map<number, ArrayBuffer[]>();
let currentPoolBytes = 0;

/**
 * 2の冪に丸めてバケットを決める。
 * 実サイズごとに分けると再利用がほぼ当たらないため、多少の無駄を許して粒度を粗くする。
 */
function nextPowerOf2(value: number): number {
  let size = 8;
  while (size < value) size *= 2;
  return size;
}

/** 使い終わったバッファをプールに戻す */
export function releaseBuffers(buffers: ArrayBuffer[]): void {
  for (const buffer of buffers) {
    if (currentPoolBytes + buffer.byteLength > MAX_POOL_BYTES) continue;

    currentPoolBytes += buffer.byteLength;
    const bucketSize = nextPowerOf2(buffer.byteLength);
    const bucket = bufferPool.get(bucketSize);
    if (bucket) bucket.push(buffer);
    else bufferPool.set(bucketSize, [buffer]);
  }
}

/**
 * 指定バイト数以上のバッファを得る。
 * 中身は前回の値が残っているので、呼び出し側が使う範囲を必ず書き切ること。
 */
export function getBuffer(minByteLength: number): ArrayBuffer {
  const bucketSize = nextPowerOf2(minByteLength);
  const bucket = bufferPool.get(bucketSize);

  const reused = bucket?.pop();
  if (reused) {
    currentPoolBytes -= reused.byteLength;
    return reused;
  }

  return new ArrayBuffer(bucketSize);
}

/** プールを空にする。テストを実行順に依存させないために使う */
export function clearBufferPool(): void {
  bufferPool.clear();
  currentPoolBytes = 0;
}

/** プールが現在抱えているバイト数。テストと診断用 */
export function pooledByteLength(): number {
  return currentPoolBytes;
}
