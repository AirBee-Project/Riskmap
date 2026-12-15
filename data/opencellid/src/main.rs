mod cell;
mod disk;
mod source;
mod writer;

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use clap::Parser;
use plateau_common::{ProgressTracker, S3Uploader};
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
    let cli = Cli::parse();
    ZoomLevel::new(cli.zoom).map_err(|e| anyhow!("無効なズームレベルです ({}): {e}", cli.zoom))?;

    let s3_uploader = if cli.stats_only {
        None
    } else {
        S3Uploader::from_env()?
    };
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

    let input = match &cli.input {
        Some(path) => path.clone(),
        None => {
            let token = cli
                .token
                .as_deref()
                .context("OPENCELLID_TOKEN か --token、または --input を指定してください")?;
            println!(
                "[{}] fetching OpenCelliD cell_towers.csv.gz...",
                ProgressTracker::timestamp()
            );
            CellSource::new(cli.cache_dir.clone(), cli.refresh_cache).fetch(token)?
        }
    };

    let filter = cli.filter();
    println!(
        "[{}] reading {}...",
        ProgressTracker::timestamp(),
        input.display()
    );
    let table = CellTable::read_gz(&input, &filter)?;
    for carrier in Carrier::ALL {
        for radio in Radio::ALL {
            let cells = table
                .layers
                .get(&Layer { carrier, radio })
                .map_or(&[][..], Vec::as_slice);
            let known = cells.iter().filter(|c| c.signal_dbm.is_some()).count();
            println!(
                "{carrier}-{radio}: {} cells, signal recorded {} ({:.1}%)",
                cells.len(),
                known,
                100.0 * known as f64 / cells.len().max(1) as f64
            );
        }
    }
    for ((mcc, mnc), count) in &table.unmapped {
        println!("unmapped PLMN {mcc}-{mnc:02}: {count} cells");
    }
    if cli.stats_only {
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
    let mut progress = ProgressTracker::with_unit(table.layers.len(), "files");
    let mut outputs = Vec::new();
    for (layer, cells) in &table.layers {
        let started = Instant::now();
        let name = layer.file_name();
        let path = cli.output_dir.join(&name);
        let count = writer.write(&path, cells).await?;
        println!(
            "{} | {name}: {} cells -> {count} range_ids in {}",
            progress.advance(1),
            cells.len(),
            ProgressTracker::format_step_duration(started.elapsed()),
        );
        outputs.push((path, name));
    }

    if let Some(uploader) = s3_uploader {
        println!(
            "[{}] uploading {} files to S3...",
            ProgressTracker::timestamp(),
            outputs.len()
        );
        uploader.upload_files(&outputs)?;
        println!("[{}] S3 upload completed", ProgressTracker::timestamp());
    }
    println!(
        "[{}] done (elapsed {})",
        ProgressTracker::timestamp(),
        progress.elapsed_str()
    );
    Ok(())
}
