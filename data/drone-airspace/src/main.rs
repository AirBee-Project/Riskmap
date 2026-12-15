mod raster;
mod source;
mod writer;

use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Result, anyhow};
use clap::Parser;
use plateau_common::{ProgressTracker, S3Uploader};
use rayon::prelude::*;
use spatial_id::{RangeId, ZoomLevel};

use crate::raster::cover_rows;
use crate::source::{AirspaceKind, Zone, read_zones};
use crate::writer::{CompactPolicy, SidWriter};

#[derive(Debug, Parser)]
#[command(
    about = "無人航空機の飛行禁止空域（空港等周辺・イエローゾーン・レッドゾーン）を .sid に書き出す"
)]
struct Cli {
    /// 同梱の GeoJSON があるディレクトリ
    #[arg(long, default_value = concat!(env!("CARGO_MANIFEST_DIR"), "/source"))]
    source_dir: PathBuf,

    /// .sid ファイルの出力先ディレクトリ
    #[arg(long, default_value = "output/drone-airspace")]
    output_dir: PathBuf,

    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 25)]
    zoom: u8,

    /// 書き出す空域の種類（省略時はすべて）
    #[arg(long, value_enum, value_delimiter = ',')]
    kind: Vec<AirspaceKind>,
}

/// 区域を置く高さ方向の位置（f）
const AIRSPACE_F: i32 = 1;

/// 一度に書き込みスレッドへ渡す区域の数
const BATCH_ZONES: usize = 16;

fn write_kind(cli: &Cli, kind: AirspaceKind, f: [i32; 2]) -> Result<PathBuf> {
    let mut zones = read_zones(&cli.source_dir.join(kind.source_file()))?;
    // 重なるところは狭い区域の名前を残すため、広い区域から書く
    zones.sort_by(|a, b| b.approx_area().total_cmp(&a.approx_area()));

    let path = cli.output_dir.join(kind.output_file());
    let _ = std::fs::remove_file(&path);
    let mut writer = SidWriter::<String>::open(&path, CompactPolicy::default())?;
    let mut progress = ProgressTracker::with_unit(zones.len(), "zones");

    for batch in zones.chunks(BATCH_ZONES) {
        let started = Instant::now();
        let covered: Vec<Vec<RangeId>> = batch
            .par_iter()
            .map(|zone| cover_zone(zone, cli.zoom, f))
            .collect::<Result<_>>()?;
        let mut count = 0usize;
        for (zone, ids) in batch.iter().zip(covered) {
            count += ids.len();
            writer.insert(ids.into_iter().map(|id| (id, zone.name.clone())).collect())?;
        }
        writer.checkpoint()?;
        let line = progress.advance(batch.len());
        println!(
            "{line} | batch {} ({count} range_ids)",
            ProgressTracker::format_step_duration(started.elapsed()),
        );
    }
    writer.finish()?;
    Ok(path)
}

fn cover_zone(zone: &Zone, z: u8, f: [i32; 2]) -> Result<Vec<RangeId>> {
    let mut ids = Vec::new();
    for rings in &zone.polygons {
        ids.extend(cover_rows(rings, z, f)?);
    }
    Ok(ids)
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    ZoomLevel::new(cli.zoom).map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;
    // 元データに高さがないので、高さ方向は f=1 の1マスだけにする
    let f = [AIRSPACE_F, AIRSPACE_F];
    let kinds: Vec<AirspaceKind> = if cli.kind.is_empty() {
        AirspaceKind::ALL.to_vec()
    } else {
        cli.kind.clone()
    };

    let s3_uploader = S3Uploader::from_env()?;
    if let Some(uploader) = &s3_uploader {
        println!(
            "[{}] verifying S3 connection and write permissions...",
            ProgressTracker::timestamp()
        );
        uploader.verify()?;
        println!(
            "[{}] S3 verification succeeded",
            ProgressTracker::timestamp()
        );
    }

    let mut written = Vec::new();
    for kind in kinds {
        println!(
            "[{}] {} -> {} | zoom={} f={}..={}",
            ProgressTracker::timestamp(),
            kind.source_file(),
            kind.output_file(),
            cli.zoom,
            f[0],
            f[1],
        );
        let path = write_kind(&cli, kind, f)?;
        written.push((path, kind.output_file().to_owned()));
    }

    if let Some(uploader) = s3_uploader {
        println!(
            "[{}] uploading {} files to S3...",
            ProgressTracker::timestamp(),
            written.len()
        );
        uploader.upload_files(&written)?;
        println!("[{}] S3 upload completed", ProgressTracker::timestamp());
    }
    Ok(())
}
