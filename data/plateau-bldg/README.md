# plateau-bldg

PLATEAU API から最新年度の建物（`bldg`）CityGML を取得し、属性ごとの `.sid` ファイルを生成する CLI です。

## 出力する属性（11 ファイル）

`class`, `usage`, `roof_type`, `structure_type`, `fireproof_structure_type`, `urban_plan_type`, `area_classification_type`, `land_use_type`, `lod1_height_type`, `city_code`, `prefecture_code`

## 実行例

`data/` ディレクトリで実行します。処理済みの GML キャッシュは既定で逐次削除されます。

```bash
# テスト実行（千代田区・1ファイル）
cargo run --release -p plateau-bldg -- --city 13101 --max-files 1

# GML キャッシュを最大 4 GiB まで保持して実行
cargo run --release -p plateau-bldg -- --city 13101 --cache-max-mb 4096

# S3 互換ストレージへアップロード
AWS_ACCESS_KEY_ID=<キー> AWS_SECRET_ACCESS_KEY=<シークレット> \
AWS_ENDPOINT_URL=https://s3.example.com AWS_REGION=us-east-1 \
S3_BUCKET=public S3_PREFIX=riskmap/plateau-bldg \
cargo run --release -p plateau-bldg -- --city 13101 --max-files 1
```

## オプション

| オプション | 既定値 | 説明 |
|---|---|---|
| `--zoom <Z>` | `25` | 空間 ID のズームレベル |
| `--cache-dir <PATH>` | `cache/plateau` | キャッシュの保存先 |
| `--cache-max-mb <MB>` | `0` | GML キャッシュ上限（環境変数 `CACHE_MAX_MB` 可、`0` で即削除） |
| `--output-dir <PATH>` | `output/plateau-bldg` | `.sid` の出力先 |
| `--city <CODE>` | なし | 市区町村コードで絞り込み（複数指定可） |
| `--attributes <LIST>` | 全 11 属性 | 出力する属性を絞り込み（カンマ区切り） |
| `--max-files <N>` | なし | テスト用の GML ファイル数上限 |
| `--refresh-cache` | `false` | API キャッシュを無視して再取得 |

S3 アップロードは環境変数 `S3_BUCKET` を設定したときだけ有効になります（`S3_PREFIX`・`AWS_ENDPOINT_URL`・`AWS_REGION`・`AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY` を参照）。

## Nomad での実行

[plateau-bldg.nomad.hcl](./plateau-bldg.nomad.hcl) を使い、GitHub リポジトリから直接ビルド・実行できます。

Web 画面の「HCL Variable Values」欄（または `-var-file`）には次のように設定します。

```hcl
datacenters           = ["<データセンター>"]
s3_endpoint           = "https://s3.example.com"
aws_access_key_id     = "<キー>"
aws_secret_access_key = "<シークレット>"

# 任意（省略時は .nomad.hcl の既定値）
# repo_ref   = "main"
# s3_bucket  = "public"
# s3_prefix  = "riskmap/plateau-bldg"
# extra_args = "--city 13101 --max-files 1"
```

CLI から実行する例は次のとおりです。

```sh
nomad job run \
  -var='datacenters=["<データセンター>"]' \
  -var="s3_endpoint=https://s3.example.com" \
  -var="aws_access_key_id=<キー>" \
  -var="aws_secret_access_key=<シークレット>" \
  data/plateau-bldg/plateau-bldg.nomad.hcl
```
