# 空間IDタイル描画のトレース

トレースしたデータは`.trace/`に保存される。

## 使い方

計測ありで開発サーバーを起動するコマンド。
※ログファイルが重くなるので、常時使用しない。
```bash
bun run dev:trace
```

計測データを集計するコマンド
```bash
bun run trace:analyze
```

## 仕組み

始点(`trigger`)と終点(`paint`)だけを固定し、途中の区間は`Segment[]`という配列に自由に積んでいく。集計側([tileTrace.ts](../src/tracing/tileTrace.ts)の`buildTimeline`)はこの配列を時系列に並べ、隙間を`"gap"`として自動的に埋めるだけなので、区間を追加・削除・並び替えしても集計コードの変更は不要。

- `traced(segments, "id", fn)` — `fn`の実行時間を計測して積む
- `mark(segments, "id")` — 一瞬のタイミング(区間ではなく点)を積む

Worker とメインスレッドをまたぐ処理は、`Segment[]`を素の配列としてWorkerから`postMessage`で返し、受け取り側が自分の区間と結合するだけでよい(構造化クローンできる配列なので特別な変換は不要)。

## 実装例

### Worker内に新しい計測ステップを足す

[kasaneWorker.ts](../src/workers/kasaneWorker.ts)で、fetch結果のJSONパース後に新しい処理(例: バリデーション)を足す場合:

```ts
const json = await traced(segments, "json_parse", () => res.json());

// 追加したい処理はこう包むだけ
const validated = await traced(segments, "validate", () => validateResponse(json));

const tile = await traced(segments, "decode", () => buildTileBinary(validated, req));
```

計測せずにそのまま追加しても壊れない。その区間は前後の計測点の間の「gap」に吸収されるだけ。

### メインスレッド側に新しい計測ステップを足す

[kasaneTileData.ts](../src/components/map/kasaneTileData.ts)の`requestTile`が例:

```ts
const segments: Segment[] = [];
const token = await traced(segments, "auth", () => ensureToken());
const result = await pool.run(buildJobRequest(...), signal);
segments.push(...result.segments);
```

`pool.run()`が返す`segments`(Worker側で計測された区間)を、自分で計測した区間の配列に連結しているだけ。`segments`を関数スコープで1つ持ちまわせば、401リトライのように複数回試みる場合も失敗分の区間を消さずに積める。

### Worker → メインスレッドをまたぐ区間

[kasaneWorkerPool.ts](../src/workers/kasaneWorkerPool.ts)の`run()`/`handleMessage()`が実例。`postMessage`送信直前に`dispatch`という一瞬のマーカーを`Segment`として持たせておき、Workerからの応答を受け取った直後に`main_received`マーカーを足して、Worker側の`segments`と結合している:

```ts
// 送信側: postMessage 直前にマーカーを持たせておく(トレース無効時は作らない)
if (isTraceEnabled()) {
  const dispatchAt = epochNow();
  job.dispatchSegment = { id: "dispatch", start: dispatchAt, end: dispatchAt };
}
slot.worker.postMessage(msg);

// 受信側: Workerの segments と結合して呼び出し元に返す(こちらもトレース無効時はスキップ)
let segments: Segment[] = [];
if (isTraceEnabled()) {
  const mainReceived = epochNow();
  segments = [
    ...(job.dispatchSegment ? [job.dispatchSegment] : []),
    ...msg.segments,
    { id: "main_received", start: mainReceived, end: mainReceived },
  ];
}
job.resolve({ tile: msg.payload, segments });
```

このパターンを踏襲すれば、新しく別のWorker境界をまたぐ処理を足すときも同じ形で計測できる。`isTraceEnabled()`は計測用オブジェクトを作る前にガードする(`traced`/`mark`のような内部ガードだけでは呼び出し側の`performance.now()`取得までは防げないため)。

## 補足事項

### `paint`の意味

`paint`は deck.gl の `onAfterRender`(GPUに描画コマンドを発行した直後のコールバック)で確定する。`getTileData`のPromise解決から`Tileset2D.onTileLoad → TileLayer.setNeedsUpdate()`まで同一マイクロタスク内で同期的につながっているため、フレームの取りこぼしは無い。ただしGPUコマンド発行と実際の画面表示(ラスタライズ完了・合成)の間の非同期のズレは計測できていない。

最後の計測点(`resolved`)から`paint`までは`paint_wait`という専用区間として記録され、他の未計測区間(gap)とは区別して統計に出る。

### ネットワーク内訳(DNS/TCP/TLS/TTFB)の限界

`pushNetworkSegments`はResource Timing APIから取得する。同一URL(`POST /query`)への並行リクエストが多いと、どのエントリが自分のものか一意に決められないことがあり、時間窓と近さでベストマッチさせているだけ(ベストエフォート)。取れない場合は`fetch_ttfb`という粗い1区間にフォールバックする。cross-originで`Timing-Allow-Origin`が返らない場合も同様。
