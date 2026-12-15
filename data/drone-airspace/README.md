# drone-airspace

無人航空機の飛行に許可や同意が要る空域を、種類ごとの `.sid`（`SpatialIdMap<String>`）へ書き出す CLI です。値には区域の名前（例：`成田国際空港-C外側水平表面`、`関西国際空港　空港の区域`）が入ります。

元データは `source/` に同梱しており、実行時のダウンロードはありません。

| 種類 (`--kind`) | 元データ | 出力 |
|---|---|---|
| `airport` | `03_kakusyukuuikijyouhou_syuuhenkuuiki.geojson`（空港等の周辺空域） | `airport.sid` |
| `yellow_zone` | `04_kakusyukuuikijyouhou_yellowzone.geojson`（小型無人機等飛行禁止法の対象施設周辺地域） | `yellow_zone.sid` |
| `red_zone` | `05_kakusyukuuikijyouhou_redzone.geojson`（小型無人機等飛行禁止法の対象施設） | `red_zone.sid` |

## 実行例

`data/` ディレクトリで実行します。

```bash
# 3種類すべてを書き出す
cargo run --release -p drone-airspace

# レッドゾーンだけを書き出す
cargo run --release -p drone-airspace -- --kind red_zone

# S3 互換ストレージへアップロード
AWS_ACCESS_KEY_ID=<キー> AWS_SECRET_ACCESS_KEY=<シークレット> \
AWS_ENDPOINT_URL=https://s3.example.com AWS_REGION=us-east-1 \
S3_BUCKET=public S3_PREFIX=riskmap/drone-airspace \
cargo run --release -p drone-airspace
```

## オプション

| オプション | 既定値 | 説明 |
|---|---|---|
| `--kind <KIND>` | すべて | 書き出す種類（`airport`・`yellow_zone`・`red_zone`、カンマ区切りで複数可） |
| `--zoom <Z>` | `25` | 空間 ID のズームレベル |
| `--source-dir <PATH>` | `drone-airspace/source` | GeoJSON の置き場所 |
| `--output-dir <PATH>` | `output/drone-airspace` | `.sid` の出力先 |

S3 アップロードは環境変数 `S3_BUCKET` を設定したときだけ有効になります（`S3_PREFIX`・`AWS_ENDPOINT_URL`・`AWS_REGION`・`AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY` を参照）。

## 変換の決まり

- 多角形が少しでも触れる水平のマスを、行ごとに 1 件の範囲 ID にします。辺は Web メルカトル上の直線として扱います。
- 元データに高さはないので、高さ方向はどの区域も f=1 の 1 マスだけです。周辺空域の各表面（進入表面・水平表面など）の本来の高さは表していません。
- 同じ種類の中で区域が重なるところは、面積の小さい区域の名前が残ります。

## 出典

国土交通省「無人航空機飛行計画データ（2024年度）」の「各種空域情報（ジオメトリデータ）」（G空間情報センター、`links-mujinkoukuukihikoukeikaku-2024`）。実際の飛行に使うときは、最新の空域と規制を別途確認してください。

## Nomad での実行

[drone-airspace.nomad.hcl](./drone-airspace.nomad.hcl) を使い、GitHub リポジトリから直接ビルド・実行できます。

Web 画面の「HCL Variable Values」欄（または `-var-file`）には次のように設定します。

```hcl
datacenters           = ["<データセンター>"]
s3_endpoint           = "https://s3.example.com"
aws_access_key_id     = "<キー>"
aws_secret_access_key = "<シークレット>"

# 任意（省略時は .nomad.hcl の既定値）
# repo_ref   = "main"
# s3_bucket  = "public"
# s3_prefix  = "riskmap/drone-airspace"
# extra_args = "--kind red_zone"
```

CLI から実行する例は次のとおりです。

```sh
nomad job run \
  -var='datacenters=["<データセンター>"]' \
  -var="s3_endpoint=https://s3.example.com" \
  -var="aws_access_key_id=<キー>" \
  -var="aws_secret_access_key=<シークレット>" \
  data/drone-airspace/drone-airspace.nomad.hcl
```
