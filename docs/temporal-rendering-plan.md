# 時間方向の描画対応プラン

`riskmap_dev` に `is_temporal: true` のテーブル（movingroute1〜3）を入れたが、フロントは
時間方向の描画に対応していない。対応方針をまとめる。

## 1. 現状

| 項目 | 状態 |
|---|---|
| `timeStore`（currentTime / isPlaying / playbackSpeed） | 実装済み |
| `TimePanel`（TimeBar + 再生コントロール） | `App.tsx` にマウント済み |
| 地図と時間の連動 | **なし**。currentTime を誰も購読していない |
| `TileBinary` の時間フィールド | **なし**（ボクセル化の際に落とした） |
| `TableRef` の `is_temporal` | **なし**（`TableSummarySchema` に未定義） |
| timeStore の初期値 | `currentTime` 2025-01-01 / `maxTime` 2030-01-01。データ（2026-03-09）と無関係 |

Senri も**タイル経路は時間非対応**で、時間フィルタは手入力ID・JSON経路にしかない
（`MapContainer.tsx` の `geom.startTime <= currentTime && currentTime <= geom.endTime`、
配列を毎フレーム `filter` する CPU 実装）。タイルには件数が桁違いなので、この方式は流用できない。

## 2. 調査で分かったこと

### Kasane API の制約

- **クエリ言語に時間の演算子が無い**。`shift` / `extrude` / `falloff` / `zoomOut` はすべて空間軸のみ。
  → 時間の絞り込みは**リクエストの `spatial_ids` に付ける `i` / `t` だけ**で行う。
- **静的テーブルに `i`/`t` を付けても結果は変わらない**（無視される）。実測で 2,845件 → 2,845件。
- **`i` は 5 値のみ**: `1` / `60` / `3600` / `86400` / `34359738368`。実測で 2,3,4,5,10,30,120,300,7200,604800 は拒否。
- **`i`/`t` を省略すると全時間**が返る。
- **返るセルは要求した窓にクリップされない**。内部が時間軸を2分木で持っているため、
  窓に交差する塊がそのまま返る（例: `t=[932,932]` を要求 → `t=[932,933]` が返る）。
  → **クライアント側で currentTime による絞り込みが必ず必要**。
- `zoomOut` は時間指定と併用できる。

### Presence 型の制約（movingroute が該当）

現在のクエリ組み立てのままでは **movingroute テーブルは1件も描画できない**。

| 操作 | 結果 |
|---|---|
| `zoomOut`（policy 不問） | ✅ 動く。タイル経路に必須なのでここは問題なし |
| `falloffX` / `falloffY` / `falloffF` | ❌ `operator 'falloffX' is not applicable to Presence values` |
| `merge` の `default: 0` | ❌ `value_type_mismatch: expected Null, got Number` |
| `merge` の `default: null` | ✅ 動く |
| `merge` の `default` 省略 | ❌ 422（必須フィールド） |

`DEFAULT_BUFFER` が `{x:5, y:5, f:3}` なので `buildLayerQuery` は必ず `falloff` を積み、
`MERGE_DEFAULT` も `0` 固定。**どちらも Presence では 400 になる。**

### 実測（movingroute1 / x,y 窓は経路全体を含む）

| 要求 | 返却セル数 | 所要 |
|---|---|---|
| 時間指定なし（全時間 905秒） | 3,471 | 876ms |
| 全時間を明示 | 3,471 | 477ms |
| 60秒窓 | 2,371 | 324ms |
| 1秒窓 | 80 | 109ms |
| 60秒窓 + zoomOut(z21) | 88 | 175ms |

**この規模なら全時間を1回で取っても 0.5 秒**。窓を切る意味は薄い。ただし日単位に広がる
データでは成り立たないので、窓の仕組み自体は用意する。

## 3. 設計方針

### 方針A: `is_temporal` で経路を分ける

`TableSummarySchema` に `is_temporal` を追加し、レイヤが1つでも temporal を含むかで分岐する。

- **すべて false** → 現状のまま。時間属性も `DataFilterExtension` も付けない（コスト増をゼロに）
- **true を含む** → 以下の temporal 経路

### 方針B: 「まとめてフェッチ、フレームは GPU で切る」

再生のたびに fetch すると破綻する。**全時間ぶんを1回取っておき、再生は GPU のフィルタ範囲を
変えるだけ**にする。

```
[fetch] タイルごとに全時間ぶんを1回取得（実測 477ms / 3,471セル）
          ↓ Worker が各ボクセルの [tStart, tEnd] も TypedArray に書く
[render] DataFilterExtension の filterRange を currentTime に合わせる
          ↓ 再生・スクラブは uniform の更新だけ
          → 再フェッチなし・三角形分割なし・60fps
```

`@deck.gl/extensions` の `DataFilterExtension` を使う。`filterSize: 2` で
`getFilterValue = [tStart, tEnd]` とし、

```
filterRange = [[-Infinity, T], [T, Infinity]]   // T = currentTime
```

とすれば `tStart <= T <= tEnd` のボクセルだけが残る（区間が現在時刻を含むもの）。

**精度**: UNIX 秒（約 1.77e9）は float32 では約128秒の粒度しかなく使えない。
**時間範囲の開始時刻からの相対秒**（0〜数百）で持てば float32 で正確。`fp64: true` は不要。

### 方針C: 時間の粒度は `i=1` 固定

`i` が 5 値しか許されないので、窓の指定は常に `i=1`（＝ t は UNIX 秒そのもの）で行う。
movingroute のデータも投入時に `i=5` → `i=1` + 5秒幅の区間へ正規化済みで、絶対時刻は一致している。

## 4. 実装ステップ

### Phase 1: is_temporal を運ぶ
- `TableSummarySchema` に `is_temporal: z.boolean()` を追加
- `MergedQuery` に `isTemporal`（レイヤのいずれかが true）を持たせる

### Phase 2: 時間を TileBinary に載せる
- `buildTileBinary` / `buildTileBinaryFromArrow` で `i`/`t` を読み、
  `tStart = t[0] * i - rangeStart`、`tEnd = (t[1]+1) * i - rangeStart` を
  頂点ごとの `Float32Array`（`count × 5 × 2`）に書く
- 非 temporal のときは配列を作らない（`allocateCellBuffers` を分岐）
- `tileTransferables` に追加。バッファプールもそのまま通す

### Phase 3: GPU フィルタで描画
- `@deck.gl/extensions` を `package.json` に追加（現在は `deck.gl` 経由で node_modules にあるだけ）
- `createVoxelLayer` に `extensions: [new DataFilterExtension({filterSize: 2})]` と
  `getFilterValue`（binary attribute）を追加
- `filterRange` は `currentTime` から算出。**`updateTriggers` は不要**（uniform のみの更新）

### Phase 4: 時間窓と先読み
- `windowAt(t)` で `floor(t / WINDOW_SECONDS)` の窓に丸める。境界を固定することで
  同じ窓ならタイルを使い回せる
- temporal グループは **TileLayer を2枚**生成する（スロット0=偶数窓 / スロット1=奇数窓）。
  常に「現在の窓」と「次の窓」を保持し、時刻が窓を跨いだときに取り直すのは
  **表示していない側だけ**なので、境界で描画が途切れない
- `timeOrigin` は窓の開始時刻。float32 の精度はここで担保される
- 時間範囲のプローブは **タイムバーの目盛りのため**にだけ使う（取得の精度には関与しない）

## 5. 決定事項

1. **時間窓で分割する**（当初「窓=全時間」としたが撤回）。リアルタイムの電波・気象データを
   扱う予定があり、総時間が実質無限になるため、1リクエストの重さを一定に保つ必要がある。
   `WINDOW_SECONDS = 300` で境界を固定し、現在の窓と次の窓の2枚を常に保持する。
2. **時間外のボクセルは完全に消す**。`filterSoftRange` は使わない。
3. **時間範囲は時間指定なしクエリでプローブして決める**。テーブル単位で1回だけ実行し、
   返った `t` の最小・最大から `timeStore` の `minTime` / `maxTime` を設定する。

## 6. 静的と動的の分離について

**結論: 分ける。ただし理由は「時間」ではなく「値の型」。**

調査の結果、時間そのものは混在の障害にならない。静的テーブルは `i`/`t` を無視するし、
`t` を持たないセルは Senri と同じく「常に表示」として扱えば済む。

障害になるのは **`merge` が値の型の一致を要求する**こと。
`Presence`（movingroute）と `Int`（bldg_risk）は合成できず、`default` も `null` と `0` で食い違う。
これは既存の `mixedValueTypes` 警告が示している制約そのもので、時間対応とは独立に存在する。

そのうえで、分けたほうが良い理由が時間側にもある。

- `DataFilterExtension` の属性は静的データには純粋な無駄（頂点あたり8バイト）
- `falloff`（バッファ）は Presence に適用できないので、クエリ組み立ての規則が型ごとに違う
- 時間範囲のプローブは temporal グループにしか意味がない

### 具体的な分け方

`createMergedQuery` を **1本 → グループごとに複数** にする。

```
layers を (value_type, is_temporal) でグループ化
  → グループごとに MergedQuery を作る
  → グループごとに TileLayer を1枚生成する
```

- 各 TileLayer は独立にタイルを取得する（Worker プールは共有のまま）
- `merge` の `default` はグループの型で決める（Presence → `null`、数値 → `0`）
- `falloff` は Presence グループでは積まない（バッファUIも隠す）
- temporal グループの TileLayer だけ `DataFilterExtension` と `i`/`t` を付ける

## 7. 残る制約: 再生速度

再生速度は最大 `1day/s`（86,400倍）まで選べる。窓が 300秒だと、この速度では
**3.5ミリ秒で窓を消費**するため、取得が追いつかない。

これは窓サイズの調整では解決しない。1秒間に1日ぶんのデータを取ることになるためで、
根本的には**時間軸の集約演算子**（空間の `zoomOut` に相当するもの）が API に必要になる。
現状のクエリ言語は `shiftX` / `falloffY` / `zoomOut` など**すべて空間軸専用**で、
時間軸の演算子が1つも無い。

当面は「高速再生では表示が追随しきらない」ことを許容する。

## 8. 先に潰すべき前提

Phase 1 より前に、**現在のクエリ組み立てが Presence テーブルで 400 になる**問題を直す必要がある。
これは時間対応とは別件だが、これが直らないと movingroute を画面に出せないため実質の Phase 0。

- `queryBuilder.ts` の `MERGE_DEFAULT = 0` を型に応じて `null` / `0` に分ける
- `buildLayerQuery` が Presence のとき `falloff` を積まないようにする
- `DEFAULT_BUFFER` を Presence レイヤに適用しない（UI 側でバッファ入力を出さない）
