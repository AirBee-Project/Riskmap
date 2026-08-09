# dronemap

## アプリ概要

「dronemap」は、Kasane 上のテーブルをレイヤーとして重ね合わせ、ドローンのリスクマップを作るツールです。
描画には deck.gl を採用しており、大量の時空間IDを高速にレンダリングできます。

### レイヤー

左パネルの「レイヤーを追加」から、Kasane 上に存在する全データベース・全テーブルを一覧表示し、
任意のテーブルをレイヤーとして追加できます。各レイヤーには次のクエリを設定できます。

- **バッファ** — XYF 各方向の半径。`falloffLinearX/Y/F` として送られます。
- **カラースケール**
  - Int / Float: 最小値・最大値（現状 UI のみ。後述）
  - Enum: 選択肢ごとに 0-100 の値を割り当て、`mapValues` で数値化します

### merge

レイヤーに積んだクエリ付きテーブルは、Kasane の `merge`（`policy: max` / `default: 0`）で
1本のクエリへ左畳み込みされ、`POST /query` に投げられます。返ってきた時空間IDは点として描画します。

`merge` は型が混在すると 400 になるため、Enum は `mapValues` で Int 化して揃えています。
Float と Int が混ざる場合は左パネルに警告を出します。

### 初期表示位置

`plateau` データが室蘭にしか入っていないため、初期表示を室蘭（141.00368, 42.35186 / zoom 18）にしています。
クエリは zoom 17 以上でしか走らないので、初期ズームもそれ以上にしてあります。
変更は `src/stores/mapStore.ts` の `viewState` です。

### 既知の制限: カラースケールの最小値・最大値

Kasane の `QueryNode` には値を定数倍する演算子が無いため（`source` / `filterValues` /
`shiftX,Y,F` / `zoomOut` / `extrudeX,Y,F` / `falloffLinearX,Y,F` / `merge` / `mapValues` の14種のみ）、
Int / Float の最小値・最大値は UI とグラフの表示のみで、クエリには反映していません。
スケール演算子が追加されたら `src/utils/kasane/queryBuilder.ts` に差し込みます。

### セットアップ
```bash
bun install
```

`.env` に Kasane の接続情報を設定してください（`.env.example` 参照）。

### 開発サーバーの起動
```bash
bun run dev
```

### ビルド
```bash
bun run build
```

### プレビュー
```bash
bun run preview
```

### 各種コマンド

| コマンド | 内容 |
| :--- | :--- |
| `bun run check` | Biome によるコードチェックと自動修正 |
| `bun run format` | コードの整形 |
| `bun run lint` | Biome によるルール違反の確認 |
| `bun run test` | Vitest によるテストの実行 |
| `bun run typecheck` | TypeScript の型チェック |
| `bun run ci` | コミット前の総合チェック |
