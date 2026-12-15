mod cache;
mod converter;
mod gsi_api;

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use clap::Parser;
use common::runlog::{self, Progress, Unit};
use common::{GmlCacheEvictor, S3Uploader};
use rayon::ThreadPoolBuilder;
use rayon::prelude::*;
use spatial_id::ZoomLevel;
use spatial_id::geometry::format::Dem;

use crate::cache::DemCache;
use crate::converter::{CompactPolicy, DemSidWriter};
use crate::gsi_api::{
    BBox, DemLayer, GsiClient, TileCoord, decode_dem_png, decode_dem_png_quadrant,
};

#[derive(Debug, Parser)]
#[command(about = "国土地理院の標高タイルから dem.sid ファイルを生成する")]
struct Cli {
    /// ローカルキャッシュの保存先ディレクトリ
    #[arg(long, default_value = "cache/gsi-dem")]
    cache_dir: PathBuf,

    /// タイルキャッシュの最大サイズ (MiB)。0 で処理済みタイルを逐次削除する
    #[arg(long, default_value_t = 0, env = "CACHE_MAX_MB")]
    cache_max_mb: u64,

    /// .sid ファイルの出力先ディレクトリ
    #[arg(long, default_value = "output/gsi-dem")]
    output_dir: PathBuf,

    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 25)]
    zoom: u8,

    /// 対象の経緯度範囲（south,west,north,east。省略時は日本全土）
    #[arg(long)]
    bbox: Option<BBox>,

    /// 処理するベースタイル数（z=14）の上限（テスト用）
    #[arg(long)]
    max_tiles: Option<usize>,

    /// タイル一覧キャッシュを無視して再探索する
    #[arg(long)]
    refresh_cache: bool,
}

fn fetch_tile_dems(
    client: &GsiClient,
    cache: &DemCache,
    base_tile: TileCoord,
) -> Result<(Vec<Dem>, Vec<PathBuf>)> {
    let children = base_tile.children();
    let mut dems = Vec::new();
    let mut used_paths = Vec::new();
    let mut missing_quadrants = Vec::new();

    for (q, child) in children.into_iter().enumerate() {
        let mut found = None;
        for layer in DemLayer::FIVE_METER {
            if let Some(path) = cache.tile_png(client, layer, child)? {
                found = Some(path);
                break;
            }
        }
        if let Some(path) = found {
            let bytes = fs::read(&path)
                .with_context(|| format!("PNG の読み込みに失敗しました: {}", path.display()))?;
            dems.push(decode_dem_png(&bytes, child)?);
            used_paths.push(path);
        } else {
            missing_quadrants.push((q, child));
        }
    }

    if !missing_quadrants.is_empty()
        && let Some(path) = cache.tile_png(client, DemLayer::Dem10b, base_tile)?
    {
        let bytes = fs::read(&path)
            .with_context(|| format!("PNG の読み込みに失敗しました: {}", path.display()))?;
        if missing_quadrants.len() == 4 {
            dems.push(decode_dem_png(&bytes, base_tile)?);
        } else {
            for (q, child) in missing_quadrants {
                dems.push(decode_dem_png_quadrant(&bytes, child, q)?);
            }
        }
        used_paths.push(path);
    }

    Ok((dems, used_paths))
}

fn main() -> Result<()> {
    runlog::report(run())
}

fn run() -> Result<()> {
    let cli = Cli::parse();
    ZoomLevel::new(cli.zoom).map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;

    let s3_uploader = S3Uploader::from_env()?;
    let mut phases = Vec::new();
    if s3_uploader.is_some() {
        phases.push("verify");
    }
    phases.extend(["discover", "convert", "finish"]);
    if s3_uploader.is_some() {
        phases.push("upload");
    }
    let bbox = cli.bbox.unwrap_or(BBox::JAPAN);
    runlog::start("gsi-dem", &phases)
        .kv("zoom", cli.zoom)
        .kv(
            "bbox",
            format!("{},{},{},{}", bbox.south, bbox.west, bbox.north, bbox.east),
        )
        .kv_opt("max_tiles", cli.max_tiles)
        .kv("cache_max_mb", cli.cache_max_mb)
        .kv("output", cli.output_dir.display())
        .emit();

    if let Some(uploader) = &s3_uploader {
        runlog::phase("verify").emit();
        uploader.verify()?;
    }

    runlog::phase("discover").emit();
    let client = GsiClient::default();
    let cache = DemCache::new(cli.cache_dir, cli.refresh_cache);
    let mut tiles = cache.land_tiles(&client, bbox)?;
    let found_tiles = tiles.len();
    if let Some(max_tiles) = cli.max_tiles {
        tiles.truncate(max_tiles);
    }
    if tiles.is_empty() {
        bail!("対象の標高タイルが見つかりません（--bbox の指定を確認してください）");
    }
    let total_tiles = tiles.len();
    runlog::item("land_tiles")
        .kv("found", found_tiles)
        .kv("target", total_tiles)
        .kv("tile_zoom", 14)
        .emit();

    let compact_policy = CompactPolicy {
        min_bytes: 64 * 1024 * 1024,
        growth_ratio: 2.0,
    };
    runlog::phase("convert").kv("tiles", total_tiles).emit();
    let mut writer = DemSidWriter::open(&cli.output_dir, cli.zoom, compact_policy)?;
    let mut evictor = GmlCacheEvictor::new(Some(cli.cache_max_mb.saturating_mul(1024 * 1024)));
    let mut progress = Progress::new(Unit::Count("tiles"), total_tiles as u64);

    let fetch_pool = ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .context("ダウンロードスレッドプールの起動に失敗しました")?;

    const BATCH_SIZE: usize = 32;
    const CHECKPOINT_INTERVAL: usize = 256;
    let mut processed_tiles = 0usize;
    let mut empty_tiles = 0usize;
    let mut total_range_ids = 0usize;
    let mut since_checkpoint = 0usize;
    let output_path = cli.output_dir.join(DemSidWriter::FILE_NAME);

    for (batch_idx, chunk) in tiles.chunks(BATCH_SIZE).enumerate() {
        let first = chunk[0];
        runlog::set_context("tile", format!("{}/{}/{}", first.z, first.x, first.y));
        let fetch_started = Instant::now();
        let fetched: Vec<(Vec<Dem>, Vec<PathBuf>)> = fetch_pool.install(|| {
            chunk
                .par_iter()
                .map(|&tile| fetch_tile_dems(&client, &cache, tile))
                .collect::<Result<Vec<_>>>()
        })?;
        let fetch_took = fetch_started.elapsed();

        let mut batch_dems = Vec::new();
        let mut batch_paths = Vec::new();
        let mut batch_empty = 0usize;
        for (mut dems, mut paths) in fetched {
            if dems.is_empty() {
                batch_empty += 1;
            }
            batch_dems.append(&mut dems);
            batch_paths.append(&mut paths);
        }
        let png_bytes: u64 = batch_paths
            .iter()
            .filter_map(|p| fs::metadata(p).ok())
            .map(|m| m.len())
            .sum();

        let ingest_started = Instant::now();
        let range_count = writer.ingest_dems(&batch_dems)?;
        for path in batch_paths {
            evictor.on_processed(path);
        }

        processed_tiles += chunk.len();
        empty_tiles += batch_empty;
        total_range_ids += range_count;
        since_checkpoint += chunk.len();
        runlog::item("batch")
            .kv("n", batch_idx + 1)
            .kv("first", format!("{}/{}/{}", first.z, first.x, first.y))
            .kv("tiles", chunk.len())
            .kv("empty", batch_empty)
            .kv("dems", batch_dems.len())
            .bytes("png", png_bytes)
            .kv("range_ids", range_count)
            .kv("fetch", runlog::fmt_duration(fetch_took))
            .kv("ingest", runlog::fmt_duration(ingest_started.elapsed()))
            .emit();

        if since_checkpoint >= CHECKPOINT_INTERVAL {
            writer.checkpoint()?;
            since_checkpoint = 0;
        }

        let output_bytes = fs::metadata(&output_path).map_or(0, |m| m.len());
        let finish = runlog::compact_estimate(output_bytes);
        let mut unknown = Vec::new();
        if finish.is_none() {
            unknown.push("finish");
        }
        if s3_uploader.is_some() {
            unknown.push("upload");
        }
        progress.set_tail(finish.unwrap_or_default(), &unknown);
        if let Some(line) = progress.advance(chunk.len() as u64) {
            line.kv("range_ids", total_range_ids)
                .kv("empty_tiles", empty_tiles)
                .bytes("output", output_bytes)
                .emit();
        }
    }
    runlog::clear_context("tile");

    let output_bytes = fs::metadata(&output_path).map_or(0, |m| m.len());
    runlog::phase("finish")
        .bytes("output", output_bytes)
        .kv_opt(
            "estimate",
            runlog::compact_estimate(output_bytes).map(runlog::fmt_duration),
        )
        .emit();
    writer.finish()?;

    if let Some(uploader) = s3_uploader {
        runlog::phase("upload")
            .kv("files", 1)
            .bytes("bytes", fs::metadata(&output_path).map_or(0, |m| m.len()))
            .emit();
        uploader.upload_files(&[(output_path.clone(), DemSidWriter::FILE_NAME.to_owned())])?;
    }
    runlog::done()
        .kv("tiles", processed_tiles)
        .kv("empty_tiles", empty_tiles)
        .kv("range_ids", total_range_ids)
        .bytes("output", fs::metadata(&output_path).map_or(0, |m| m.len()))
        .kv("output_file", output_path.display())
        .emit();
    Ok(())
}
