# gsi-dem

国土地理院の公開標高タイル（`dem5a_png`・`dem5b_png`・`dem5c_png` 優先、未整備域は `dem_png` で補完）を取得し、地形の空間 ID を値なしの `dem.sid`（`SpatialIdMap<()>`）へ保存する CLI です。

## 実行例

`data/` ディレクトリで実行します。処理済みのタイルキャッシュは既定で逐次削除されます。

```bash
# テスト実行（東京駅周辺・最大 2 タイル）
cargo run --release -p gsi-dem -- --bbox 35.67,139.75,35.69,139.78 --max-tiles 2

# タイルキャッシュを最大 4 GiB まで保持して実行
cargo run --release -p gsi-dem -- --bbox 35.67,139.75,35.69,139.78 --cache-max-mb 4096

# S3 互換ストレージへアップロード
AWS_ACCESS_KEY_ID=<キー> AWS_SECRET_ACCESS_KEY=<シークレット> \
AWS_ENDPOINT_URL=https://s3.example.com AWS_REGION=us-east-1 \
S3_BUCKET=public S3_PREFIX=riskmap/gsi-dem \
cargo run --release -p gsi-dem -- --bbox 35.67,139.75,35.69,139.78 --max-tiles 2
```

## オプション

| オプション | 既定値 | 説明 |
|---|---|---|
| `--zoom <Z>` | `25` | 空間 ID のズームレベル |
| `--cache-dir <PATH>` | `cache/gsi-dem` | キャッシュの保存先 |
| `--cache-max-mb <MB>` | `0` | タイルキャッシュ上限（環境変数 `CACHE_MAX_MB` 可、`0` で即削除） |
| `--output-dir <PATH>` | `output/gsi-dem` | `dem.sid` の出力先 |
| `--bbox <S,W,N,E>` | 日本全土 | 対象の経緯度範囲（`south,west,north,east`） |
| `--max-tiles <N>` | なし | テスト用のベースタイル数（z=14）上限 |
| `--refresh-cache` | `false` | 探索済みタイル一覧キャッシュを無視して再探索 |

S3 アップロードは環境変数 `S3_BUCKET` を設定したときだけ有効になります（`S3_PREFIX`・`AWS_ENDPOINT_URL`・`AWS_REGION`・`AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY` を参照）。

## Nomad での実行

[gsi-dem.nomad.hcl](./gsi-dem.nomad.hcl) を使い、GitHub リポジトリから直接ビルド・実行できます。

Web 画面の「HCL Variable Values」欄（または `-var-file`）には次のように設定します。

```hcl
datacenters           = ["<データセンター>"]
s3_endpoint           = "https://s3.example.com"
aws_access_key_id     = "<キー>"
aws_secret_access_key = "<シークレット>"

# 任意（省略時は .nomad.hcl の既定値）
# repo_ref   = "main"
# s3_bucket  = "public"
# s3_prefix  = "riskmap/gsi-dem"
# extra_args = "--bbox 35.67,139.75,35.69,139.78 --max-tiles 2"
```

CLI から実行する例は次のとおりです。

```sh
nomad job run \
  -var='datacenters=["<データセンター>"]' \
  -var="s3_endpoint=https://s3.example.com" \
  -var="aws_access_key_id=<キー>" \
  -var="aws_secret_access_key=<シークレット>" \
  data/gsi-dem/gsi-dem.nomad.hcl
```
