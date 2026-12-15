use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::str::FromStr;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use common::runlog::{self, Progress, Unit};
use flate2::read::GzDecoder;

use crate::cell::{Cell, Layer, Radio};

/// OpenCelliD の全件 CSV（gzip）を取得してキャッシュする。
pub struct CellSource {
    cache_dir: PathBuf,
    refresh: bool,
}

impl CellSource {
    const FILE_NAME: &str = "cell_towers.csv.gz";
    const DOWNLOAD_URL: &str = "https://opencellid.org/ocid/downloads";

    pub fn new(cache_dir: PathBuf, refresh: bool) -> Self {
        Self { cache_dir, refresh }
    }

    /// キャッシュがあればそれを、なければダウンロードしたファイルを返す。
    ///
    /// 全件ファイルは大きいので、明示しない限り取り直さない。
    pub fn fetch(&self, token: &str) -> Result<PathBuf> {
        let path = self.cache_dir.join(Self::FILE_NAME);
        if path.exists() && !self.refresh {
            runlog::item("cache_hit")
                .kv("file", path.display())
                .bytes("size", fs::metadata(&path).map_or(0, |m| m.len()))
                .emit();
            return Ok(path);
        }
        fs::create_dir_all(&self.cache_dir).with_context(|| {
            format!(
                "キャッシュディレクトリの作成に失敗しました: {}",
                self.cache_dir.display()
            )
        })?;
        // URL にトークンが入るので、エラーには URL を含めない
        let response = ureq::get(Self::DOWNLOAD_URL)
            .query("token", token)
            .query("type", "full")
            .query("file", Self::FILE_NAME)
            .call()
            .map_err(|e| anyhow::anyhow!("OpenCelliD からの取得に失敗しました: {e}"))?;
        let length = response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok());
        let mut reader = response.into_body().into_reader();

        // 失敗を伝える本文が成功の応答で返ってもそのまま保存しないよう、gzip の先頭かどうかで確かめる
        let mut head = [0u8; 2];
        let read = read_up_to(&mut reader, &mut head)?;
        if head[..read] != [0x1f, 0x8b] {
            let mut body = String::new();
            reader.take(512).read_to_string(&mut body).ok();
            let message = format!("{}{}", String::from_utf8_lossy(&head[..read]), body);
            bail!("OpenCelliD が gzip 以外を返しました: {}", message.trim());
        }

        let partial = path.with_extension("gz.part");
        let mut file = File::create(&partial)
            .with_context(|| format!("ファイルを作成できません: {}", partial.display()))?;
        file.write_all(&head)?;
        let started = Instant::now();
        // 長さが分からないときは、受け取った量だけを数える
        let mut progress = length.map(|len| Progress::new(Unit::Bytes, len));
        if let Some(p) = progress.as_mut() {
            p.advance(head.len() as u64);
        }
        let mut received = head.len() as u64;
        let mut last_report = Instant::now();
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = reader
                .read(&mut buf)
                .context("ダウンロード中に通信が切れました")?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n])?;
            received += n as u64;
            match progress.as_mut() {
                Some(p) => {
                    if let Some(line) = p.advance(n as u64) {
                        line.emit();
                    }
                }
                None if last_report.elapsed() >= Duration::from_secs(30) => {
                    last_report = Instant::now();
                    runlog::item("download")
                        .bytes("received", received)
                        .kv("elapsed", runlog::fmt_duration(started.elapsed()))
                        .emit();
                }
                None => {}
            }
        }
        file.sync_all()?;
        fs::rename(&partial, &path)?;
        runlog::item("downloaded")
            .kv("file", path.display())
            .bytes("size", received)
            .took(started.elapsed())
            .emit();
        Ok(path)
    }
}

/// 読んだバイト数を数える Read
struct CountingReader<R> {
    inner: R,
    count: Rc<std::cell::Cell<u64>>,
}

impl<R: Read> Read for CountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.count.set(self.count.get() + n as u64);
        Ok(n)
    }
}

fn read_up_to(reader: &mut impl Read, buf: &mut [u8]) -> Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..])? {
            0 => break,
            n => filled += n,
        }
    }
    Ok(filled)
}

/// 対象の経緯度範囲（south,west,north,east）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BBox {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
}

impl BBox {
    fn contains(&self, lat: f64, lon: f64) -> bool {
        (self.south..=self.north).contains(&lat) && (self.west..=self.east).contains(&lon)
    }
}

impl FromStr for BBox {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self> {
        let parts: Vec<f64> = s
            .split(',')
            .map(|p| p.trim().parse::<f64>())
            .collect::<std::result::Result<_, _>>()
            .with_context(|| format!("--bbox の形式が不正です（south,west,north,east）: {s}"))?;
        let [south, west, north, east] = parts[..] else {
            bail!("--bbox は 4 つの数値（south,west,north,east）で指定してください: {s}");
        };
        if south >= north || west >= east {
            bail!("--bbox の範囲が不正です（south < north, west < east が必要）: {s}");
        }
        Ok(Self {
            south,
            west,
            north,
            east,
        })
    }
}

/// 使う行の条件と、半径の丸め方。
#[derive(Debug, Clone, Copy)]
pub struct CellFilter {
    pub bbox: Option<BBox>,
    pub min_samples: u32,
    pub min_range_m: f64,
    pub max_range_lte_m: f64,
    pub max_range_nr_m: f64,
}

impl CellFilter {
    fn accepts(&self, cell: &Cell) -> bool {
        cell.samples >= self.min_samples && self.bbox.is_none_or(|b| b.contains(cell.lat, cell.lon))
    }

    /// OpenCelliD の range は計測点のばらつきから出した値で、数十 km の外れ値があるため丸める
    pub fn radius_m(&self, cell: &Cell) -> f64 {
        let max = match cell.radio {
            Radio::Lte => self.max_range_lte_m,
            Radio::Nr => self.max_range_nr_m,
        };
        cell.range_m.clamp(self.min_range_m, max)
    }
}

/// 読み込んだセルを会社・方式ごとに分けたもの。
#[derive(Debug, Default)]
pub struct CellTable {
    pub layers: BTreeMap<Layer, Vec<Cell>>,
    /// 日本の PLMN だが会社に振り分けられなかった行数。対応表を足す手がかりにする
    pub unmapped: BTreeMap<(u16, u16), usize>,
}

impl CellTable {
    const JAPAN_MCC: [u16; 2] = [440, 441];

    /// gzip の CSV を読む。進み具合は読んだ圧縮前のバイト数で `progress` 行に出す。
    pub fn read_gz(path: &Path, filter: &CellFilter) -> Result<Self> {
        let file = File::open(path)
            .with_context(|| format!("ファイルを開けません: {}", path.display()))?;
        let total = file.metadata().map_or(0, |m| m.len());
        let consumed = Rc::new(std::cell::Cell::new(0u64));
        let counting = CountingReader {
            inner: file,
            count: Rc::clone(&consumed),
        };
        let mut progress = Progress::new(Unit::Bytes, total);
        let mut reported = 0u64;
        let table = Self::read_with(BufReader::new(GzDecoder::new(counting)), filter, |rows| {
            let now = consumed.get();
            if let Some(line) = progress.advance(now - reported) {
                line.kv("rows", rows).emit();
            }
            reported = now;
        })
        .with_context(|| format!("CSV の読み込みに失敗しました: {}", path.display()))?;
        if let Some(line) = progress.advance(total.saturating_sub(reported)) {
            line.emit();
        }
        Ok(table)
    }

    #[cfg(test)]
    pub fn read(reader: impl BufRead, filter: &CellFilter) -> Result<Self> {
        Self::read_with(reader, filter, |_| {})
    }

    /// `tick` は一定の行数ごとに、それまでに読んだ行数で呼ばれる
    fn read_with(
        reader: impl BufRead,
        filter: &CellFilter,
        mut tick: impl FnMut(usize),
    ) -> Result<Self> {
        const TICK_ROWS: usize = 100_000;
        let mut table = Self::default();
        for (row, line) in reader.lines().enumerate() {
            if row % TICK_ROWS == 0 {
                tick(row);
            }
            let Some(cell) = Cell::parse(&line?) else {
                continue;
            };
            if !Self::JAPAN_MCC.contains(&cell.mcc) || !filter.accepts(&cell) {
                continue;
            }
            match cell.layer() {
                Some(layer) => table.layers.entry(layer).or_default().push(cell),
                None => *table.unmapped.entry((cell.mcc, cell.mnc)).or_default() += 1,
            }
        }
        Ok(table)
    }
}

#[cfg(test)]
mod tests {
    use crate::cell::Carrier;

    use super::*;

    const FILTER: CellFilter = CellFilter {
        bbox: None,
        min_samples: 2,
        min_range_m: 100.0,
        max_range_lte_m: 5000.0,
        max_range_nr_m: 2000.0,
    };

    /// 国外・計測不足・未対応の会社を除いて振り分ける
    #[test]
    fn read_groups_japanese_cells_by_layer() {
        let csv = "\
radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal
LTE,440,10,1,1,0,139.7,35.6,800,5,1,0,0,-90
NR,440,20,1,2,0,139.7,35.6,300,5,1,0,0,0
LTE,440,10,1,3,0,139.7,35.6,800,1,1,0,0,-90
LTE,310,260,1,4,0,-122.4,37.7,800,5,1,0,0,-90
LTE,440,99,1,5,0,139.7,35.6,800,5,1,0,0,-90
";
        let table = CellTable::read(csv.as_bytes(), &FILTER).unwrap();
        let docomo_lte = Layer {
            carrier: Carrier::Docomo,
            radio: Radio::Lte,
        };
        let softbank_nr = Layer {
            carrier: Carrier::Softbank,
            radio: Radio::Nr,
        };
        assert_eq!(table.layers[&docomo_lte].len(), 1);
        assert_eq!(table.layers[&softbank_nr].len(), 1);
        assert_eq!(table.layers.len(), 2);
        assert_eq!(table.unmapped[&(440, 99)], 1);
    }

    /// 半径は方式ごとの上限と共通の下限で丸める
    #[test]
    fn radius_is_clamped_per_radio() {
        let cell = |radio: &str, range: f64| {
            Cell::parse(&format!(
                "{radio},440,10,1,1,0,139.7,35.6,{range},5,1,0,0,-90"
            ))
            .unwrap()
        };
        assert_eq!(FILTER.radius_m(&cell("LTE", 30_000.0)), 5000.0);
        assert_eq!(FILTER.radius_m(&cell("NR", 30_000.0)), 2000.0);
        assert_eq!(FILTER.radius_m(&cell("NR", 0.0)), 100.0);
    }
}
