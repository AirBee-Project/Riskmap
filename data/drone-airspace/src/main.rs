mod raster;
mod source;
mod writer;

use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Result, anyhow};
use clap::Parser;
use common::S3Uploader;
use common::runlog::{self, Progress, Unit};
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

/// 区域が覆う行（y）の数の見積もり。処理時間はおおよそ行の数に比例するので、進み具合の重みに使う
fn zone_rows(zone: &Zone, z: u8) -> u64 {
    let lats = zone.polygons.iter().flatten().flatten().map(|p| p[1]);
    let (min, max) = lats.fold((f64::MAX, f64::MIN), |(lo, hi), lat| {
        (lo.min(lat), hi.max(lat))
    });
    if min > max {
        return 1;
    }
    let y = |lat: f64| {
        let rad = lat.to_radians();
        (1.0 - (rad.tan() + 1.0 / rad.cos()).ln() / std::f64::consts::PI) / 2.0
            * f64::from(1u32 << z.min(31))
    };
    ((y(min) - y(max)).abs().ceil() as u64).max(1)
}

struct KindZones {
    kind: AirspaceKind,
    zones: Vec<Zone>,
    rows: Vec<u64>,
}

fn write_kind(
    cli: &Cli,
    target: &KindZones,
    f: [i32; 2],
    progress: &mut Progress,
    zones_done: &mut usize,
    total_zones: usize,
    unknown: &[&'static str],
) -> Result<PathBuf> {
    let kind = target.kind;
    let path = cli.output_dir.join(kind.output_file());
    let _ = std::fs::remove_file(&path);
    let mut writer = SidWriter::<String>::open(&path, CompactPolicy::default())?;

    for (batch, rows) in target
        .zones
        .chunks(BATCH_ZONES)
        .zip(target.rows.chunks(BATCH_ZONES))
    {
        runlog::set_context("zone", &batch[0].name);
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
        *zones_done += batch.len();
        let batch_rows: u64 = rows.iter().sum();
        runlog::item("batch")
            .kv("kind", kind.output_file())
            .kv("zones", batch.len())
            .kv("first", &batch[0].name)
            .kv("rows", batch_rows)
            .kv("range_ids", count)
            .took(started.elapsed())
            .emit();
        // この種類の最後の compact を見積もりに足す
        let size = std::fs::metadata(&path).map_or(0, |m| m.len());
        let mut excludes = unknown.to_vec();
        let finish = runlog::compact_estimate(size);
        if finish.is_none() {
            excludes.push("finish");
        }
        progress.set_tail(finish.unwrap_or_default(), &excludes);
        if let Some(line) = progress.advance(batch_rows) {
            line.kv("zones", format!("{zones_done}/{total_zones}"))
                .kv("kind", kind.output_file())
                .emit();
        }
    }
    runlog::clear_context("zone");
    writer.finish()?;
    runlog::item("written")
        .kv("kind", kind.output_file())
        .kv("zones", target.zones.len())
        .bytes("size", std::fs::metadata(&path).map_or(0, |m| m.len()))
        .emit();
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
    runlog::report(run())
}

fn run() -> Result<()> {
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
    let mut phases = Vec::new();
    if s3_uploader.is_some() {
        phases.push("verify");
    }
    phases.extend(["read", "convert"]);
    if s3_uploader.is_some() {
        phases.push("upload");
    }
    runlog::start("drone-airspace", &phases)
        .kv("zoom", cli.zoom)
        .kv("f", format!("{}..={}", f[0], f[1]))
        .kv(
            "kinds",
            kinds
                .iter()
                .map(|k| k.output_file())
                .collect::<Vec<_>>()
                .join(","),
        )
        .kv("source", cli.source_dir.display())
        .kv("output", cli.output_dir.display())
        .emit();

    if let Some(uploader) = &s3_uploader {
        runlog::phase("verify").emit();
        uploader.verify()?;
    }

    runlog::phase("read").emit();
    let mut targets = Vec::new();
    for kind in kinds {
        let mut zones = read_zones(&cli.source_dir.join(kind.source_file()))?;
        // 重なるところは狭い区域の名前を残すため、広い区域から書く
        zones.sort_by(|a, b| b.approx_area().total_cmp(&a.approx_area()));
        let rows: Vec<u64> = zones.iter().map(|z| zone_rows(z, cli.zoom)).collect();
        runlog::item("source")
            .kv("kind", kind.output_file())
            .kv("file", kind.source_file())
            .kv("zones", zones.len())
            .kv("rows", rows.iter().sum::<u64>())
            .emit();
        targets.push(KindZones { kind, zones, rows });
    }
    let total_zones: usize = targets.iter().map(|t| t.zones.len()).sum();
    let total_rows: u64 = targets.iter().flat_map(|t| &t.rows).sum();

    runlog::phase("convert")
        .kv("zones", total_zones)
        .kv("rows", total_rows)
        .emit();
    let mut progress = Progress::new(Unit::Count("rows"), total_rows);
    let unknown: &[&str] = if s3_uploader.is_some() {
        &["upload"]
    } else {
        &[]
    };
    let mut zones_done = 0usize;
    let mut written = Vec::new();
    for target in &targets {
        let path = write_kind(
            &cli,
            target,
            f,
            &mut progress,
            &mut zones_done,
            total_zones,
            unknown,
        )?;
        written.push((path, target.kind.output_file().to_owned()));
    }

    if let Some(uploader) = s3_uploader {
        runlog::phase("upload")
            .kv("files", written.len())
            .bytes("bytes", runlog::dir_bytes(&cli.output_dir))
            .emit();
        uploader.upload_files(&written)?;
    }
    runlog::done()
        .kv("zones", total_zones)
        .bytes("output", runlog::dir_bytes(&cli.output_dir))
        .kv("output_dir", cli.output_dir.display())
        .emit();
    Ok(())
}
