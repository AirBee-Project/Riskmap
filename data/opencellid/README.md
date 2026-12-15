# opencellid

[OpenCelliD](https://opencellid.org/) の基地局データ（`cell_towers.csv.gz`）から、日本の携帯電話会社ごと・通信方式（LTE・NR）ごとに、電波の強さの `.sid`（`SpatialIdMap<i16>`）を書き出す CLI です。

## 出力

`docomo`・`au`・`softbank`・`rakuten` と `lte`・`nr` の組ごとに 1 ファイル、最大 8 ファイルを書き出します（例: `docomo-lte.sid`）。

- 各セルを、推定位置を中心・推定半径（`range`）を半径とする地表の円とみなし、中心が円に入るボクセルに値を入れます。
- 値はそのセルの平均の受信電力 `averageSignal`（dBm、負の値）です。記録のないセル、または -150〜-20 dBm の外の値は `0`（強さ不明）にします。
- 同じ会社・方式の円が重なる場所には、いちばん強い値を入れます。強さの分かるセルは、不明のセルより優先します。
- データに高さの情報はないため、鉛直方向は `--f` で指定した 1 マスだけに値を入れます。

会社は MCC・MNC で振り分けます。サブブランドや MVNO の計測は回線元の会社に入ります。

| 会社 | MCC-MNC |
|---|---|
| docomo | 440-10 |
| au | 440-50, 440-51, 440-54, 440-78 |
| softbank | 440-20 |
| rakuten | 440-11 |

振り分けられなかった日本の MCC-MNC は、実行時に件数を表示します。

## データとライセンス

OpenCelliD のデータは [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) です。書き出した `.sid` も同じライセンスで公開し、出典として OpenCelliD を表示してください。

位置と半径は利用者の端末の計測から推定した値で、実際のエリアとは一致しません。上空の電波の状況も表しません。

ダウンロードには OpenCelliD の API トークンが必要です。取得回数を抑えるため、一度取得したファイルはキャッシュを使い回します。

## 実行例

`data/` ディレクトリで実行します。

```bash
# 件数と強さの記録率だけを確認する
OPENCELLID_TOKEN=<トークン> cargo run --release -p opencellid -- --stats-only

# 東京駅周辺だけを書き出す
OPENCELLID_TOKEN=<トークン> cargo run --release -p opencellid -- --bbox 35.67,139.75,35.69,139.78

# 取得済みのファイルから書き出し、S3 互換ストレージへアップロードする
AWS_ACCESS_KEY_ID=<キー> AWS_SECRET_ACCESS_KEY=<シークレット> \
AWS_ENDPOINT_URL=https://s3.example.com AWS_REGION=us-east-1 \
S3_BUCKET=public S3_PREFIX=riskmap/opencellid \
cargo run --release -p opencellid -- --input cache/opencellid/cell_towers.csv.gz
```

## オプション

| オプション | 既定値 | 説明 |
|---|---|---|
| `--token <TOKEN>` | なし | OpenCelliD の API トークン（環境変数 `OPENCELLID_TOKEN` 可） |
| `--input <PATH>` | なし | ダウンロードせずに読む `cell_towers.csv.gz` |
| `--cache-dir <PATH>` | `cache/opencellid` | ダウンロードしたファイルの保存先 |
| `--refresh-cache` | `false` | キャッシュがあってもダウンロードし直す |
| `--output-dir <PATH>` | `output/opencellid` | `.sid` の出力先 |
| `--zoom <Z>` | `25` | 空間 ID のズームレベル |
| `--f <F>` | `1` | 値を入れる鉛直方向のインデックス（1 マス） |
| `--bbox <S,W,N,E>` | 日本全体 | 対象の経緯度範囲（セルの中心で判定） |
| `--min-samples <N>` | `2` | これより計測数の少ないセルを除く |
| `--min-range <M>` | `100` | 半径の下限（m） |
| `--max-range-lte <M>` | `5000` | LTE の半径の上限（m） |
| `--max-range-nr <M>` | `2000` | NR の半径の上限（m） |
| `--stats-only` | `false` | 件数と強さの記録率だけを表示し、`.sid` は書かない |

S3 アップロードは環境変数 `S3_BUCKET` を設定したときだけ有効になります（`S3_PREFIX`・`AWS_ENDPOINT_URL`・`AWS_REGION`・`AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY` を参照）。

## Nomad での実行

[opencellid.nomad.hcl](./opencellid.nomad.hcl) を使い、GitHub リポジトリから直接ビルド・実行できます。

Web 画面の「HCL Variable Values」欄（または `-var-file`）には次のように設定します。

```hcl
datacenters           = ["<データセンター>"]
s3_endpoint           = "https://s3.example.com"
aws_access_key_id     = "<キー>"
aws_secret_access_key = "<シークレット>"
opencellid_token      = "<トークン>"

# 任意（省略時は .nomad.hcl の既定値）
# repo_ref   = "main"
# s3_bucket  = "public"
# s3_prefix  = "riskmap/opencellid"
# extra_args = "--stats-only"
```

CLI から実行する例は次のとおりです。

```sh
nomad job run \
  -var='datacenters=["<データセンター>"]' \
  -var="s3_endpoint=https://s3.example.com" \
  -var="aws_access_key_id=<キー>" \
  -var="aws_secret_access_key=<シークレット>" \
  -var="opencellid_token=<トークン>" \
  data/opencellid/opencellid.nomad.hcl
```
