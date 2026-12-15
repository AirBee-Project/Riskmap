mod cell;
mod disk;
mod source;
mod writer;

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use clap::Parser;
use common::S3Uploader;
use common::runlog::{self, Progress, Unit};
use spatial_id::ZoomLevel;

use crate::cell::{Carrier, Layer, Radio};
use crate::source::{BBox, CellFilter, CellSource, CellTable};
use crate::writer::LayerWriter;

#[derive(Debug, Parser)]
#[command(about = "OpenCelliD の基地局データから、会社・方式ごとの電波の強さの .sid を生成する")]
struct Cli {
    /// OpenCelliD の API トークン（--input を指定したときは不要）
    #[arg(long, env = "OPENCELLID_TOKEN", hide_env_values = true)]
    token: Option<String>,

    /// ダウンロードせずに読む cell_towers.csv.gz
    #[arg(long)]
    input: Option<PathBuf>,

    /// ダウンロードしたファイルの保存先ディレクトリ
    #[arg(long, default_value = "cache/opencellid")]
    cache_dir: PathBuf,

    /// キャッシュがあってもダウンロードし直す
    #[arg(long)]
    refresh_cache: bool,

    /// .sid ファイルの出力先ディレクトリ
    #[arg(long, default_value = "output/opencellid")]
    output_dir: PathBuf,

    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 25)]
    zoom: u8,

    /// 値を入れる鉛直方向のインデックス f（1 マスだけ）
    #[arg(long, default_value_t = 1, allow_negative_numbers = true)]
    f: i32,

    /// 対象の経緯度範囲（south,west,north,east。省略時は日本全体）
    #[arg(long)]
    bbox: Option<BBox>,

    /// これより計測数の少ないセルを除く
    #[arg(long, default_value_t = 2)]
    min_samples: u32,

    /// 半径の下限（m）
    #[arg(long, default_value_t = 100.0)]
    min_range: f64,

    /// LTE の半径の上限（m）
    #[arg(long, default_value_t = 5000.0)]
    max_range_lte: f64,

    /// NR の半径の上限（m）
    #[arg(long, default_value_t = 2000.0)]
    max_range_nr: f64,

    /// 件数と強さの記録率だけを表示し、.sid は書かない
    #[arg(long)]
    stats_only: bool,
}

impl Cli {
    fn filter(&self) -> CellFilter {
        CellFilter {
            bbox: self.bbox,
            min_samples: self.min_samples,
            min_range_m: self.min_range,
            max_range_lte_m: self.max_range_lte,
            max_range_nr_m: self.max_range_nr,
        }
    }
}

#[compio::main]
async fn main() -> Result<()> {
    runlog::report(run().await)
}

async fn run() -> Result<()> {
    let cli = Cli::parse();
    ZoomLevel::new(cli.zoom).map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;

    let s3_uploader = if cli.stats_only {
        None
    } else {
        S3Uploader::from_env()?
    };
    let mut phases = Vec::new();
    if s3_uploader.is_some() {
        phases.push("verify");
    }
    if cli.input.is_none() {
        phases.push("download");
    }
    phases.push("read");
    if !cli.stats_only {
        phases.push("convert");
    }
    if s3_uploader.is_some() {
        phases.push("upload");
    }
    let filter = cli.filter();
    runlog::start("opencellid", &phases)
        .kv("zoom", cli.zoom)
        .kv("f", cli.f)
        .kv_opt(
            "bbox",
            cli.bbox
                .map(|b| format!("{},{},{},{}", b.south, b.west, b.north, b.east)),
        )
        .kv("min_samples", cli.min_samples)
        .kv("min_range", cli.min_range)
        .kv("max_range_lte", cli.max_range_lte)
        .kv("max_range_nr", cli.max_range_nr)
        .kv("stats_only", cli.stats_only)
        .kv_opt("input", cli.input.as_ref().map(|p| p.display()))
        .kv("output", cli.output_dir.display())
        .emit();

    if let Some(uploader) = &s3_uploader {
        runlog::phase("verify").emit();
        uploader.verify()?;
    }

    let input = match &cli.input {
        Some(path) => path.clone(),
        None => {
            runlog::phase("download").emit();
            let token = cli
                .token
                .as_deref()
                .context("OPENCELLID_TOKEN か --token、または --input を指定してください")?;
            CellSource::new(cli.cache_dir.clone(), cli.refresh_cache).fetch(token)?
        }
    };

    runlog::phase("read")
        .kv("file", input.display())
        .bytes("size", fs::metadata(&input).map_or(0, |m| m.len()))
        .emit();
    let table = CellTable::read_gz(&input, &filter)?;
    for carrier in Carrier::ALL {
        for radio in Radio::ALL {
            let cells = table
                .layers
                .get(&Layer { carrier, radio })
                .map_or(&[][..], Vec::as_slice);
            let known = cells.iter().filter(|c| c.signal_dbm.is_some()).count();
            runlog::item("layer")
                .kv("layer", format!("{carrier}-{radio}"))
                .kv("cells", cells.len())
                .kv("signal_known", known)
                .kv(
                    "signal_pct",
                    format!("{:.1}", 100.0 * known as f64 / cells.len().max(1) as f64),
                )
                .emit();
        }
    }
    for ((mcc, mnc), count) in &table.unmapped {
        runlog::warn("unmapped_plmn")
            .kv("plmn", format!("{mcc}-{mnc:02}"))
            .kv("cells", count)
            .emit();
    }
    if cli.stats_only {
        runlog::done()
            .kv("layers", table.layers.len())
            .kv("cells", table.layers.values().map(Vec::len).sum::<usize>())
            .emit();
        return Ok(());
    }

    fs::create_dir_all(&cli.output_dir).with_context(|| {
        format!(
            "出力ディレクトリの作成に失敗しました: {}",
            cli.output_dir.display()
        )
    })?;
    let writer = LayerWriter {
        zoom: cli.zoom,
        f: cli.f,
        filter,
    };
    let total_cells: usize = table.layers.values().map(Vec::len).sum();
    runlog::phase("convert")
        .kv("files", table.layers.len())
        .kv("cells", total_cells)
        .emit();
    // 書き込みの時間はおおよそセルの数に比例するので、セル数で進み具合を測る
    let mut progress = Progress::new(Unit::Count("cells"), total_cells as u64);
    let unknown: &[&str] = if s3_uploader.is_some() {
        &["upload"]
    } else {
        &[]
    };
    progress.set_tail(Default::default(), unknown);
    let mut outputs = Vec::new();
    let mut total_ids = 0usize;
    for (n, (layer, cells)) in table.layers.iter().enumerate() {
        let started = Instant::now();
        let name = layer.file_name();
        runlog::set_context("file", &name);
        let path = cli.output_dir.join(&name);
        let count = writer.write(&path, cells).await?;
        total_ids += count;
        runlog::item("file")
            .kv("n", format!("{}/{}", n + 1, table.layers.len()))
            .kv("file", &name)
            .kv("cells", cells.len())
            .kv("range_ids", count)
            .bytes("size", fs::metadata(&path).map_or(0, |m| m.len()))
            .took(started.elapsed())
            .emit();
        // 1ファイルごとにしか進まないので、毎回 progress 行を出す
        progress.advance(cells.len() as u64);
        progress
            .line()
            .kv("files", format!("{}/{}", n + 1, table.layers.len()))
            .emit();
        outputs.push((path, name));
    }
    runlog::clear_context("file");

    if let Some(uploader) = s3_uploader {
        runlog::phase("upload")
            .kv("files", outputs.len())
            .bytes("bytes", runlog::dir_bytes(&cli.output_dir))
            .emit();
        uploader.upload_files(&outputs)?;
    }
    runlog::done()
        .kv("files", outputs.len())
        .kv("cells", total_cells)
        .kv("range_ids", total_ids)
        .bytes("output", runlog::dir_bytes(&cli.output_dir))
        .kv("output_dir", cli.output_dir.display())
        .emit();
    Ok(())
}
