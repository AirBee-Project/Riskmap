# 空間IDタイル描画のトレース

## 使い方

```bash
bun run dev:trace
```

地図をパン/ズームしてタイルを読み込ませた後:

```bash
bun run trace:analyze
```

`.trace/kasane-tiles.ndjson`(生データ)を集計し、ステージ別の所要時間統計・遅いタイルのランキング・同時実行数をターミナルに表示する。同じ内容は `.trace/kasane-summary.json` にも書き出される。

既定の `bun run dev` ではトレースは動かない。`.trace/` はdevサーバー起動のたびにリセットされ、gitignore済み。

## 今後の拡張方法

計測したい処理を [src/tracing/tileTrace.ts](../src/tracing/tileTrace.ts) の `traced()`/`mark()` で包むだけでよい。集計・表示コード側の変更は不要(包み忘れた区間は自動的に「未計測(gap)」として吸収されるだけで、壊れない)。

```ts
// 実処理の所要時間を測る
const json = await traced(segments, "json_parse", () => JSON.parse(text));

// 一瞬のタイミングだけ記録する
mark(segments, "worker_received");
```

- `id` は英数字+アンダースコアの機械可読キー([kasaneWorker.ts](../src/workers/kasaneWorker.ts)・[kasaneTileData.ts](../src/components/map/kasaneTileData.ts)・[kasaneWorkerPool.ts](../src/workers/kasaneWorkerPool.ts) が呼び出し元)
- Console表示用の日本語ラベルを付けたい場合は `tileTrace.ts` の `DISPLAY_LABELS` に追記する(無くても `id` がそのまま表示されるだけで動作はする)
- Worker側で計測した区間はメインスレッドに `segments` 配列としてそのまま返す([kasaneWorkerPool.ts](../src/workers/kasaneWorkerPool.ts) が受け取ってマージする)ので、Worker/メインスレッドどちらの処理も同じ2関数で計測できる
