mod converter;

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::Instant;

use anyhow::{Result, anyhow, bail};
use clap::Parser;
use common::runlog::{self, Progress, Unit};
use common::{
    CityCatalog, CitySummary, FeatureType, GmlCacheEvictor, PlateauCache, PlateauClient, S3Uploader,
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
    city_name: String,
    year: u32,
    file_index: usize,
    city_file_count: usize,
    is_city_start: bool,
    is_city_end: bool,
    file_name: String,
    /// カタログに載っているファイルサイズ（進み具合の重み）
    size_hint: u64,
    gml_path: PathBuf,
}

fn spawn_prefetcher(
    catalogs: Vec<(String, CityCatalog)>,
    cache_dir: PathBuf,
    refresh_cache: bool,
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

            for (city_idx, (pref_code, catalog)) in catalogs.iter().enumerate() {
                let total = catalog.files.len();
                let city = Arc::new(CityCodes {
                    code: catalog.city_code.clone(),
                    pref_code: pref_code.clone(),
                });
                for (idx, spec) in catalog.files.iter().enumerate() {
                    let gml_path =
                        match cache.gml_file(&client, &catalog.city_code, catalog.year, spec) {
                            Ok(path) => path,
                            Err(err) => {
                                let _ = tx.send(Err(err));
                                return;
                            }
                        };
                    let item = PrefetchedGml {
                        city_index: city_idx + 1,
                        city: Arc::clone(&city),
                        city_name: catalog.city_name.clone(),
                        year: catalog.year,
                        file_index: idx + 1,
                        city_file_count: total,
                        is_city_start: idx == 0,
                        is_city_end: idx + 1 == total,
                        file_name: spec.file_name(FeatureType::Tran),
                        size_hint: spec.file_size,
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

/// 全市区町村のカタログを先に読み、処理するファイルの数と大きさを確定する。
/// 都道府県コードはカタログにないので、市区町村一覧の値と組にして返す
fn load_catalogs(
    client: &PlateauClient,
    cache: &PlateauCache,
    cities: &[CitySummary],
    max_files: Option<usize>,
) -> Result<Vec<(String, CityCatalog)>> {
    let mut progress = Progress::new(Unit::Count("cities"), cities.len() as u64);
    let mut catalogs = Vec::with_capacity(cities.len());
    let mut remaining = max_files.unwrap_or(usize::MAX);
    for city in cities {
        if remaining == 0 {
            break;
        }
        runlog::set_context("city", &city.city_code);
        match cache.city_catalog(client, &city.city_code)? {
            Some(mut catalog) if !catalog.files.is_empty() => {
                catalog.files.truncate(remaining);
                remaining -= catalog.files.len();
                catalogs.push((city.pref_code.clone(), catalog));
            }
            Some(_) => {}
            None => runlog::warn("no_catalog")
                .kv("city", &city.city_code)
                .kv("name", &city.city)
                .emit(),
        }
        if let Some(line) = progress.advance(1) {
            line.emit();
        }
    }
    runlog::clear_context("city");
    Ok(catalogs)
}

fn main() -> Result<()> {
    runlog::report(run())
}

fn run() -> Result<()> {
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
    let mut phases = Vec::new();
    if s3_uploader.is_some() {
        phases.push("verify");
    }
    phases.extend(["catalog", "convert", "finish"]);
    if s3_uploader.is_some() {
        phases.push("upload");
    }
    runlog::start("plateau-tran", &phases)
        .kv("zoom", cli.zoom)
        .kv(
            "attributes",
            attrs
                .iter()
                .map(|a| a.file_name())
                .collect::<Vec<_>>()
                .join(","),
        )
        .kv_opt("city", (!cli.city.is_empty()).then(|| cli.city.join(",")))
        .kv_opt("max_files", cli.max_files)
        .kv("cache_max_mb", cli.cache_max_mb)
        .kv("output", cli.output_dir.display())
        .emit();

    if let Some(uploader) = &s3_uploader {
        runlog::phase("verify").emit();
        uploader.verify()?;
    }

    runlog::phase("catalog").emit();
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
    let catalogs = load_catalogs(&client, &cache, &cities, cli.max_files)?;
    let total_cities = catalogs.len();
    let total_files: usize = catalogs.iter().map(|(_, c)| c.files.len()).sum();
    if total_files == 0 {
        bail!("対象の GML ファイルが見つかりません");
    }
    let total_bytes: u64 = catalogs
        .iter()
        .flat_map(|(_, c)| &c.files)
        .map(|f| f.file_size)
        .sum();
    let missing_sizes = catalogs
        .iter()
        .flat_map(|(_, c)| &c.files)
        .filter(|f| f.file_size == 0)
        .count();
    // カタログにサイズがないファイルがあると重みが偏るので、そのときはファイル数で測る
    let unit = if missing_sizes == 0 {
        Unit::Bytes
    } else {
        runlog::warn("file_size_missing")
            .kv("files", missing_sizes)
            .kv("fallback", "count")
            .emit();
        Unit::Count("files")
    };

    let compact_policy = CompactPolicy {
        min_bytes: 64 * 1024 * 1024,
        growth_ratio: 2.0,
    };
    runlog::phase("convert")
        .kv("cities", total_cities)
        .kv("files", total_files)
        .bytes("bytes", total_bytes)
        .emit();
    let mut writer = TranSidWriter::open(&cli.output_dir, cli.zoom, &attrs, compact_policy)?;
    let (rx, prefetcher) = spawn_prefetcher(catalogs, cli.cache_dir, cli.refresh_cache);

    let mut progress = Progress::new(
        unit,
        match unit {
            Unit::Bytes => total_bytes,
            Unit::Count(_) => total_files as u64,
        },
    );
    let mut evictor = GmlCacheEvictor::new(Some(cli.cache_max_mb.saturating_mul(1024 * 1024)));
    let mut processed_files = 0usize;
    let mut processed_features = 0usize;

    loop {
        let wait_started = Instant::now();
        let Ok(item) = rx.recv() else { break };
        let item = item?;
        let wait = wait_started.elapsed();
        if item.is_city_start {
            runlog::set_context("city", &item.city.code);
            runlog::item("city")
                .kv("n", format!("{}/{}", item.city_index, total_cities))
                .kv("city", &item.city.code)
                .kv("pref", &item.city.pref_code)
                .kv("name", &item.city_name)
                .kv("year", item.year)
                .kv("files", item.city_file_count)
                .emit();
        }
        runlog::set_context("file", &item.file_name);

        let step_started = Instant::now();
        let size = fs::metadata(&item.gml_path).map_or(0, |m| m.len());
        let count = writer.ingest_gml_file(&item.gml_path, &item.city, None)?;
        evictor.on_processed(item.gml_path);
        processed_files += 1;
        processed_features += count;
        runlog::item("gml")
            .kv("city", &item.city.code)
            .kv("n", format!("{}/{}", item.file_index, item.city_file_count))
            .kv("file", &item.file_name)
            .bytes("size", size)
            .kv("features", count)
            .kv("wait", runlog::fmt_duration(wait))
            .took(step_started.elapsed())
            .emit();

        if item.is_city_end {
            writer.checkpoint()?;
        }

        let finish = runlog::compact_estimate(runlog::dir_bytes(&cli.output_dir));
        let mut unknown = Vec::new();
        if finish.is_none() {
            unknown.push("finish");
        }
        if s3_uploader.is_some() {
            unknown.push("upload");
        }
        progress.set_tail(finish.unwrap_or_default(), &unknown);
        let amount = match unit {
            Unit::Bytes => item.size_hint,
            Unit::Count(_) => 1,
        };
        if let Some(line) = progress.advance(amount) {
            line.kv("files", format!("{processed_files}/{total_files}"))
                .kv("features", processed_features)
                .kv("city", format!("{}/{}", item.city_index, total_cities))
                .emit();
        }
    }

    prefetcher
        .join()
        .map_err(|_| anyhow!("先読みスレッドがパニックしました"))?;
    let output_bytes = runlog::dir_bytes(&cli.output_dir);
    runlog::phase("finish")
        .bytes("output", output_bytes)
        .kv_opt(
            "estimate",
            runlog::compact_estimate(output_bytes).map(runlog::fmt_duration),
        )
        .emit();
    writer.finish()?;

    let files: Vec<(PathBuf, String)> = attrs
        .iter()
        .map(|kind| {
            let name = kind.file_name().to_owned();
            (cli.output_dir.join(&name), name)
        })
        .collect();
    if let Some(uploader) = s3_uploader {
        runlog::phase("upload")
            .kv("files", files.len())
            .bytes("bytes", runlog::dir_bytes(&cli.output_dir))
            .emit();
        uploader.upload_files(&files)?;
    }
    runlog::done()
        .kv("files", processed_files)
        .kv("features", processed_features)
        .bytes("output", runlog::dir_bytes(&cli.output_dir))
        .kv("output_dir", cli.output_dir.display())
        .emit();
    Ok(())
}
