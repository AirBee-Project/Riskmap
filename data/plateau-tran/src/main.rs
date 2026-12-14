mod converter;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::Instant;

use anyhow::{Result, anyhow, bail};
use clap::Parser;
use plateau_common::{
    CitySummary, FeatureType, GmlCacheEvictor, PlateauCache, PlateauClient, ProgressTracker,
    S3Uploader,
};
use spatial_id::ZoomLevel;

use crate::converter::{AttrKind, CityCodes, CompactPolicy, TranSidWriter};

#[derive(Debug, Parser)]
#[command(about = "PLATEAU API から最新の交通データを取得し、属性ごとの .sid ファイルを生成する")]
struct Cli {
    /// ローカルキャッシュの保存先ディレクトリ
    #[arg(long, default_value = "cache/plateau-tran")]
    cache_dir: PathBuf,

    /// GML キャッシュの最大サイズ (MiB)。0 で処理済み GML を逐次削除する
    #[arg(long, default_value_t = 0, env = "CACHE_MAX_MB")]
    cache_max_mb: u64,

    /// .sid ファイルの出力先ディレクトリ
    #[arg(long, default_value = "output/plateau-tran")]
    output_dir: PathBuf,

    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 25)]
    zoom: u8,

    /// 処理する GML ファイル数の上限（テスト用）
    #[arg(long)]
    max_files: Option<usize>,

    /// 対象の市区町村コード（カンマ区切り・複数指定可）
    #[arg(long, value_delimiter = ',')]
    city: Vec<String>,

    /// 出力する属性（省略時は全属性）
    #[arg(long, value_delimiter = ',')]
    attributes: Vec<AttrKind>,

    /// API レスポンスのキャッシュを無視して再取得する
    #[arg(long)]
    refresh_cache: bool,
}

struct PrefetchedGml {
    city_index: usize,
    city: Arc<CityCodes>,
    year: u32,
    file_index: usize,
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
            let client = PlateauClient::default();
            let cache = PlateauCache::new(cache_dir, refresh_cache, FeatureType::Tran);
            let mut sent_files = 0usize;

            for (city_idx, summary) in cities.iter().enumerate() {
                let catalog = match cache.city_catalog(&client, &summary.city_code) {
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
                        city_index: city_idx + 1,
                        city: Arc::clone(&city),
                        year: catalog.year,
                        file_index: idx + 1,
                        city_file_count: total,
                        is_city_start: idx == 0,
                        is_city_end: idx + 1 == total,
                        file_name: spec.file_name(FeatureType::Tran),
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

    ZoomLevel::new(cli.zoom).map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;

    let s3_uploader = S3Uploader::from_env()?;
    if let Some(uploader) = &s3_uploader {
        println!("[{}] verifying S3 connection and write permissions...", ProgressTracker::timestamp());
        uploader.verify()?;
        println!("[{}] S3 verification succeeded", ProgressTracker::timestamp());
    }

    let client = PlateauClient::default();
    let cache = PlateauCache::new(cli.cache_dir.clone(), cli.refresh_cache, FeatureType::Tran);

    let mut cities = cache.cities(&client)?;
    if !cli.city.is_empty() {
        let codes: HashSet<&str> = cli.city.iter().map(String::as_str).collect();
        cities.retain(|c| codes.contains(c.city_code.as_str()));
    }
    if cities.is_empty() {
        bail!("対象の自治体が見つかりません（--city の指定を確認してください）");
    }

    let total_cities = cities.len();
    println!(
        "[{}] target: {} cities | zoom={} | attributes={}",
        ProgressTracker::timestamp(),
        total_cities,
        cli.zoom,
        attrs.len()
    );

    let compact_policy = CompactPolicy {
        min_bytes: 64 * 1024 * 1024,
        growth_ratio: 2.0,
    };
    let mut writer = TranSidWriter::open(&cli.output_dir, cli.zoom, &attrs, compact_policy)?;
    let (rx, prefetcher) =
        spawn_prefetcher(cities, cli.cache_dir, cli.refresh_cache, cli.max_files);

    let mut progress = ProgressTracker::new(total_cities);
    let mut evictor = GmlCacheEvictor::new(Some(cli.cache_max_mb.saturating_mul(1024 * 1024)));
    let mut processed_files = 0usize;
    let mut processed_features = 0usize;

    for item in rx {
        let item = item?;
        if item.is_city_start {
            println!(
                "[{}] [{}/{}] city={} year={} files={}",
                ProgressTracker::timestamp(),
                item.city_index,
                total_cities,
                item.city.code,
                item.year,
                item.city_file_count
            );
        }

        let step_started = Instant::now();
        let count = writer.ingest_gml_file(&item.gml_path, &item.city, None)?;
        evictor.on_processed(item.gml_path);
        processed_files += 1;
        processed_features += count;
        println!(
            "[{}]   - [{}/{}] {}: {} features ({} | total {} files / {} features | elapsed {})",
            ProgressTracker::timestamp(),
            item.file_index,
            item.city_file_count,
            item.file_name,
            count,
            ProgressTracker::format_step_duration(step_started.elapsed()),
            processed_files,
            processed_features,
            progress.elapsed_str(),
        );

        if item.is_city_end {
            writer.checkpoint()?;
            println!("{}", progress.on_city_completed());
        }
    }

    prefetcher
        .join()
        .map_err(|_| anyhow!("先読みスレッドがパニックしました"))?;
    writer.finish()?;
    println!(
        "[{}] done: {} files / {} features -> {} (elapsed {})",
        ProgressTracker::timestamp(),
        processed_files,
        processed_features,
        cli.output_dir.display(),
        progress.elapsed_str(),
    );

    if let Some(uploader) = s3_uploader {
        let files: Vec<(PathBuf, String)> = attrs
            .iter()
            .map(|kind| {
                let name = kind.file_name().to_owned();
                (cli.output_dir.join(&name), name)
            })
            .collect();
        println!(
            "[{}] uploading {} files to S3...",
            ProgressTracker::timestamp(),
            files.len()
        );
        uploader.upload_files(&files)?;
        println!("[{}] S3 upload completed", ProgressTracker::timestamp());
    }
    Ok(())
}
