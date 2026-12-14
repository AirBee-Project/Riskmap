mod cache;
mod converter;
mod gsi_api;

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use clap::Parser;
use plateau_common::{GmlCacheEvictor, ProgressTracker, S3Uploader};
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
    let cli = Cli::parse();
    ZoomLevel::new(cli.zoom)
        .map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;

    let s3_uploader = S3Uploader::from_env()?;
    if let Some(uploader) = &s3_uploader {
        println!("[{}] verifying S3 connection and write permissions...", ProgressTracker::timestamp());
        uploader.verify()?;
        println!("[{}] S3 verification succeeded", ProgressTracker::timestamp());
    }

    let bbox = cli.bbox.unwrap_or(BBox::JAPAN);
    let client = GsiClient::default();
    let cache = DemCache::new(cli.cache_dir, cli.refresh_cache);

    println!("[{}] discovering land tiles...", ProgressTracker::timestamp());
    let mut tiles = cache.land_tiles(&client, bbox)?;
    if let Some(max_tiles) = cli.max_tiles {
        tiles.truncate(max_tiles);
    }
    if tiles.is_empty() {
        bail!("対象の標高タイルが見つかりません（--bbox の指定を確認してください）");
    }

    let total_tiles = tiles.len();
    println!(
        "[{}] target: {} tiles (z=14) | zoom={}",
        ProgressTracker::timestamp(),
        total_tiles,
        cli.zoom
    );

    let compact_policy = CompactPolicy {
        min_bytes: 64 * 1024 * 1024,
        growth_ratio: 2.0,
    };
    let mut writer = DemSidWriter::open(&cli.output_dir, cli.zoom, compact_policy)?;
    let mut evictor = GmlCacheEvictor::new(Some(cli.cache_max_mb.saturating_mul(1024 * 1024)));
    let mut progress = ProgressTracker::with_unit(total_tiles, "tiles");

    let fetch_pool = ThreadPoolBuilder::new()
        .num_threads(8)
        .build()
        .context("ダウンロードスレッドプールの起動に失敗しました")?;

    const BATCH_SIZE: usize = 32;
    const CHECKPOINT_INTERVAL: usize = 256;
    let mut processed_tiles = 0usize;
    let mut since_checkpoint = 0usize;

    for chunk in tiles.chunks(BATCH_SIZE) {
        let step_started = Instant::now();
        let fetched: Vec<(Vec<Dem>, Vec<PathBuf>)> = fetch_pool.install(|| {
            chunk
                .par_iter()
                .map(|&tile| fetch_tile_dems(&client, &cache, tile))
                .collect::<Result<Vec<_>>>()
        })?;

        let mut batch_dems = Vec::new();
        let mut batch_paths = Vec::new();
        for (mut dems, mut paths) in fetched {
            batch_dems.append(&mut dems);
            batch_paths.append(&mut paths);
        }

        let range_count = writer.ingest_dems(&batch_dems)?;
        for path in batch_paths {
            evictor.on_processed(path);
        }

        processed_tiles += chunk.len();
        since_checkpoint += chunk.len();
        let line = progress.advance(chunk.len());
        println!(
            "{line} | batch {} ({} range_ids)",
            ProgressTracker::format_step_duration(step_started.elapsed()),
            range_count,
        );

        if since_checkpoint >= CHECKPOINT_INTERVAL {
            writer.checkpoint()?;
            since_checkpoint = 0;
        }
    }

    writer.finish()?;
    println!(
        "[{}] done: {} tiles -> {}/{} (elapsed {})",
        ProgressTracker::timestamp(),
        processed_tiles,
        cli.output_dir.display(),
        DemSidWriter::FILE_NAME,
        progress.elapsed_str(),
    );

    if let Some(uploader) = s3_uploader {
        let file = (
            cli.output_dir.join(DemSidWriter::FILE_NAME),
            DemSidWriter::FILE_NAME.to_owned(),
        );
        println!(
            "[{}] uploading {} to S3...",
            ProgressTracker::timestamp(),
            DemSidWriter::FILE_NAME
        );
        uploader.upload_files(&[file])?;
        println!("[{}] S3 upload completed", ProgressTracker::timestamp());
    }
    Ok(())
}
