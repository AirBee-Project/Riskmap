# 空間IDタイル描画のトレース
トレースしたデータは`.trace`に保存される。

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

## 今後の拡張方法

計測したい処理を [src/tracing/tileTrace.ts](../src/tracing/tileTrace.ts) の `traced()`/`mark()` で包むだけでよい。集計・表示コード側の変更は不要(包み忘れた区間は自動的に「未計測(gap)」として吸収されるだけで、壊れない)。

```ts
// 実処理の所要時間を測る
const json = await traced(segments, "json_parse", () => JSON.parse(text));

// 一瞬のタイミングだけ記録する
mark(segments, "worker_received");
```

