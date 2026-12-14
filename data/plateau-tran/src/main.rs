mod cache;
mod converter;
mod plateau_api;
mod s3;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;

use anyhow::{Result, anyhow};
use clap::Parser;

use crate::cache::PlateauCache;
use crate::converter::{AttrKind, CityCodes, CompactPolicy, TranSidWriter};
use crate::plateau_api::{CitySummary, PlateauClient};
use crate::s3::{S3Config, S3Uploader};

#[derive(Debug, Parser)]
#[command(about = "PLATEAU API から最新の交通データを取得し、属性ごとの .sid ファイルを生成する")]
struct Cli {
    /// ローカルキャッシュの保存先ディレクトリ
    #[arg(long, default_value = "cache/plateau-tran")]
    cache_dir: PathBuf,

    /// .sid ファイルの出力先ディレクトリ
    #[arg(long, default_value = "output/plateau-tran")]
    output_dir: PathBuf,

    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 25)]
    zoom: u8,

    /// 処理する自治体数の上限（テスト用）
    #[arg(long)]
    max_cities: Option<usize>,

    /// 処理する GML ファイル数の上限（テスト用）
    #[arg(long)]
    max_files: Option<usize>,

    /// 処理する地物数の上限（テスト用）
    #[arg(long)]
    max_features: Option<usize>,

    /// 対象の市区町村コード（カンマ区切り・複数指定可）
    #[arg(long, value_delimiter = ',')]
    city: Vec<String>,

    /// 対象の都道府県コード（カンマ区切り・複数指定可）
    #[arg(long, value_delimiter = ',')]
    pref: Vec<String>,

    /// 出力する属性（省略時は全属性）
    #[arg(long, value_delimiter = ',')]
    attributes: Vec<AttrKind>,

    /// API レスポンスのキャッシュを無視して再取得する
    #[arg(long)]
    refresh_cache: bool,

    /// 自動 compact を開始する最小ファイルサイズ (MiB)
    #[arg(long, default_value_t = 64)]
    compact_min_mb: u64,

    /// 前回 compact 後のサイズに対する自動 compact 発火倍率
    #[arg(long, default_value_t = 2.0)]
    compact_ratio: f64,

    /// 書き出した .sid ファイルをアップロードする S3 バケット名
    #[arg(long)]
    s3_bucket: Option<String>,

    /// S3 オブジェクトキーのプレフィックス
    #[arg(long)]
    s3_prefix: Option<String>,

    /// S3 互換ストレージのエンドポイント URL（未指定時は AWS_ENDPOINT_URL を参照）
    #[arg(long)]
    s3_endpoint: Option<String>,

    /// S3 のリージョン（未指定時は AWS_REGION を参照）
    #[arg(long)]
    s3_region: Option<String>,
}

struct PrefetchedGml {
    city: Arc<CityCodes>,
    city_name: String,
    year: u32,
    city_file_count: usize,
    is_city_start: bool,
    is_city_end: bool,
    file_name: String,
    gml_path: PathBuf,
}

fn spawn_prefetcher(
    cities: Vec<CitySummary>,
    cache_dir: PathBuf,
    refresh_cache: bool,
    max_files: Option<usize>,
) -> (
    mpsc::Receiver<Result<PrefetchedGml>>,
    thread::JoinHandle<()>,
) {
    const PREFETCH_BUFFER: usize = 4;
    let (tx, rx) = mpsc::sync_channel(PREFETCH_BUFFER);
    let handle = thread::Builder::new()
        .name("gml-prefetch".into())
        .spawn(move || {
            let client = PlateauClient::new();
            let cache = PlateauCache::new(cache_dir, refresh_cache);
            let mut sent_files = 0usize;

            for summary in &cities {
                let catalog = match cache.city_tran_catalog(&client, &summary.city_code) {
                    Ok(Some(c)) => c,
                    Ok(None) => continue,
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        return;
                    }
                };
                let city = Arc::new(CityCodes {
                    code: catalog.city_code.clone(),
                    pref_code: summary.pref_code.clone(),
                });
                let total = catalog.files.len();
                for (idx, spec) in catalog.files.iter().enumerate() {
                    if max_files.is_some_and(|max| sent_files >= max) {
                        return;
                    }
                    let gml_path =
                        match cache.gml_file(&client, &catalog.city_code, catalog.year, spec) {
                            Ok(path) => path,
                            Err(err) => {
                                let _ = tx.send(Err(err));
                                return;
                            }
                        };
                    sent_files += 1;
                    let item = PrefetchedGml {
                        city: Arc::clone(&city),
                        city_name: catalog.city_name.clone(),
                        year: catalog.year,
                        city_file_count: total,
                        is_city_start: idx == 0,
                        is_city_end: idx + 1 == total,
                        file_name: spec.file_name(),
                        gml_path,
                    };
                    if tx.send(Ok(item)).is_err() {
                        return;
                    }
                }
            }
        })
        .expect("先読みスレッドの起動に失敗しました");
    (rx, handle)
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let attrs = if cli.attributes.is_empty() {
        AttrKind::ALL.to_vec()
    } else {
        let mut seen = HashSet::new();
        cli.attributes
            .iter()
            .copied()
            .filter(|a| seen.insert(*a))
            .collect()
    };

    let s3_uploader = cli
        .s3_bucket
        .as_ref()
        .map(|bucket| {
            S3Uploader::new(&S3Config {
                bucket: bucket.clone(),
                prefix: cli.s3_prefix.clone(),
                endpoint: cli.s3_endpoint.clone(),
                region: cli.s3_region.clone(),
            })
        })
        .transpose()?;

    let client = PlateauClient::new();
    let cache = PlateauCache::new(cli.cache_dir.clone(), cli.refresh_cache);

    let mut cities = cache.tran_cities(&client)?;
    if !cli.pref.is_empty() {
        let prefs: HashSet<&str> = cli.pref.iter().map(String::as_str).collect();
        cities.retain(|c| prefs.contains(c.pref_code.as_str()));
    }
    if !cli.city.is_empty() {
        let codes: HashSet<&str> = cli.city.iter().map(String::as_str).collect();
        cities.retain(|c| codes.contains(c.city_code.as_str()));
    }
    if let Some(max_cities) = cli.max_cities {
        cities.truncate(max_cities);
    }

    println!(
        "対象自治体: {} 件 / ズーム: {} / 属性数: {}",
        cities.len(),
        cli.zoom,
        attrs.len()
    );

    let compact_policy = CompactPolicy {
        min_bytes: cli.compact_min_mb.saturating_mul(1024 * 1024),
        growth_ratio: cli.compact_ratio.max(1.1),
    };
    let writer = TranSidWriter::open(&cli.output_dir, cli.zoom, &attrs, compact_policy)?;
    let (rx, prefetcher) =
        spawn_prefetcher(cities, cli.cache_dir, cli.refresh_cache, cli.max_files);

    let mut processed_files = 0usize;
    let mut processed_features = 0usize;

    for item in rx {
        let item = item?;
        let remaining_features = cli
            .max_features
            .map(|max| max.saturating_sub(processed_features));
        if remaining_features == Some(0) {
            break;
        }
        if item.is_city_start {
            println!(
                "[{}] {} ({}年, {} ファイル)",
                item.city.code, item.city_name, item.year, item.city_file_count
            );
        }

        let count = writer.ingest_gml_file(&item.gml_path, &item.city, remaining_features)?;
        processed_files += 1;
        processed_features += count;
        println!(
            "  - {}: {} 件 (累計 {} ファイル / {} 件)",
            item.file_name, count, processed_files, processed_features
        );

        if item.is_city_end {
            writer.checkpoint()?;
        }
        if cli
            .max_features
            .is_some_and(|max| processed_features >= max)
        {
            break;
        }
    }

    // 早期終了時に先読みスレッドを停止させてから終了処理を行う
    prefetcher
        .join()
        .map_err(|_| anyhow!("先読みスレッドがパニックしました"))?;
    writer.finish()?;
    println!(
        "完了: {} ファイル / {} 件を {} へ出力しました",
        processed_files,
        processed_features,
        cli.output_dir.display()
    );

    if let Some(uploader) = s3_uploader {
        let files: Vec<(PathBuf, String)> = attrs
            .iter()
            .map(|kind| {
                let name = kind.file_name().to_owned();
                (cli.output_dir.join(&name), name)
            })
            .collect();
        println!("S3 へ {} ファイルをアップロードします...", files.len());
        uploader.upload_files(&files)?;
        println!("S3 アップロードが完了しました");
    }
    Ok(())
}
