use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use common::runlog;
use rayon::prelude::*;
use spatial_id::RangeId;
use spatial_id::collection::DiskValue;
use spatial_id::collection::disk::SpatialIdMap;

use crate::cell::Cell;
use crate::disk::{Disk, Row};
use crate::source::CellFilter;

/// compact して、かかった時間とサイズをログに書く
async fn compact_logged<V: DiskValue>(map: &mut SpatialIdMap<V>, label: &str) -> Result<()> {
    let before = map.file_size();
    let started = Instant::now();
    map.compact().await?;
    runlog::compacted(label, before, map.file_size(), started.elapsed());
    Ok(())
}

/// 1 つの会社・方式のセルを、平均の強さ (dBm) を値とする .sid に書く。
pub struct LayerWriter {
    pub zoom: u8,
    pub f: i32,
    pub filter: CellFilter,
}

/// 書き込み待ちの円。行は北から順に並ぶ。
struct ActiveDisk {
    rows: Vec<Row>,
    priority: (bool, i16),
}

/// 1 行のなかで、ある順位の円が覆う区間。
type Span = (u32, [u32; 2], (bool, i16));

impl LayerWriter {
    /// 重なりを解く単位の行数。円の行をまとめて持つので、メモリはこの帯にかかる円の数で決まる
    const BAND_ROWS: u32 = 4096;
    /// 追記型のファイルは中身より速く膨らむので、この大きさを超えて倍になるたびに詰め直す
    const COMPACT_MIN_BYTES: u64 = 64 * 1024 * 1024;

    /// 書いた空間IDの件数を返す。既存のファイルは作り直す。
    ///
    /// 円を順に上書きすると重なりの分だけ木の編集が増えるので、帯ごとに行の重なりを解いてから書く。
    pub async fn write(&self, path: &Path, cells: &[Cell]) -> Result<usize> {
        if path.exists() {
            fs::remove_file(path)
                .with_context(|| format!("既存の .sid を消せません: {}", path.display()))?;
        }
        let mut pending: Vec<(Disk, (bool, i16), [u32; 2])> = cells
            .iter()
            .map(|cell| {
                let disk = Disk {
                    lat: cell.lat,
                    lon: cell.lon,
                    radius_m: self.filter.radius_m(cell),
                };
                (disk, cell.priority(), disk.y_span(self.zoom))
            })
            .collect();
        pending.sort_by_key(|(_, _, span)| span[0]);

        let mut map = SpatialIdMap::<i16>::open(path)
            .await
            .with_context(|| format!(".sid ファイルを開けませんでした: {}", path.display()))?;
        let label = runlog::file_label(path);
        let mut compacted_bytes = map.file_size();
        let mut written = 0;
        let mut next = 0;
        let mut active: Vec<ActiveDisk> = Vec::new();
        while next < pending.len() || !active.is_empty() {
            let band_start = active
                .iter()
                .map(|d| d.rows[0].y)
                .chain(pending.get(next).map(|(_, _, span)| span[0]))
                .min()
                .unwrap_or(0);
            let band_end = band_start.saturating_add(Self::BAND_ROWS - 1);
            let entering = pending[next..]
                .iter()
                .take_while(|(_, _, span)| span[0] <= band_end)
                .count();
            active.par_extend(pending[next..next + entering].par_iter().map(
                |(disk, priority, _)| ActiveDisk {
                    rows: disk.rows(self.zoom),
                    priority: *priority,
                },
            ));
            next += entering;

            let mut spans: Vec<Span> = Vec::new();
            for disk in &mut active {
                let taken = disk.rows.partition_point(|r| r.y <= band_end);
                spans.extend(disk.rows.drain(..taken).map(|r| (r.y, r.x, disk.priority)));
            }
            active.retain(|d| !d.rows.is_empty());

            for (value, ids) in self.resolve_band(spans)? {
                written += ids.len();
                map.insert(ids, value).await?;
            }
            let size = map.file_size();
            if size >= Self::COMPACT_MIN_BYTES && size >= compacted_bytes.max(1) * 2 {
                compact_logged(&mut map, &label).await?;
                compacted_bytes = map.file_size();
            } else {
                map.commit().await?;
            }
        }
        compact_logged(&mut map, &label).await?;
        map.close()
            .await
            .map_err(|e| anyhow!(".sid の書き込みを閉じられませんでした: {e}"))?;
        Ok(written)
    }

    /// 帯の区間を行ごとに重なりなしへ直し、値ごとの空間IDにまとめる。
    fn resolve_band(&self, mut spans: Vec<Span>) -> Result<BTreeMap<i16, Vec<RangeId>>> {
        spans.par_sort_unstable_by_key(|(y, x, _)| (*y, x[0]));
        let pieces: Vec<Vec<(i16, RangeId)>> = spans
            .par_chunk_by(|a, b| a.0 == b.0)
            .map(|row| {
                Self::row_envelope(row)
                    .into_iter()
                    .map(|(x, value)| {
                        RangeId::new(self.zoom, self.f, x, row[0].0)
                            .map(|id| (value, id))
                            .map_err(|e| anyhow!("空間IDの作成に失敗しました: {e}"))
                    })
                    .collect()
            })
            .collect::<Result<_>>()?;
        let mut by_value: BTreeMap<i16, Vec<RangeId>> = BTreeMap::new();
        for (value, id) in pieces.into_iter().flatten() {
            by_value.entry(value).or_default().push(id);
        }
        Ok(by_value)
    }

    /// 同じ行の区間を、各位置で順位のいちばん高い値だけが残る、重ならない区間に直す。
    fn row_envelope(row: &[Span]) -> Vec<([u32; 2], i16)> {
        let mut events: Vec<(u64, bool, (bool, i16))> = row
            .iter()
            .flat_map(|(_, x, p)| [(x[0] as u64, true, *p), (x[1] as u64 + 1, false, *p)])
            .collect();
        events.sort_unstable_by_key(|(x, _, _)| *x);

        let mut open: BTreeMap<(bool, i16), usize> = BTreeMap::new();
        let mut out = Vec::new();
        let mut current: Option<(u64, i16)> = None;
        for at_x in events.chunk_by(|a, b| a.0 == b.0) {
            let x = at_x[0].0;
            for (_, starts, priority) in at_x {
                let count = open.entry(*priority).or_default();
                if *starts {
                    *count += 1;
                } else {
                    *count -= 1;
                    if *count == 0 {
                        open.remove(priority);
                    }
                }
            }
            let value = open
                .last_key_value()
                .map(|((known, v), _)| if *known { *v } else { Cell::UNKNOWN_SIGNAL });
            if current.map(|(_, v)| v) == value {
                continue;
            }
            if let Some((start, v)) = current.take() {
                out.push(([start as u32, (x - 1) as u32], v));
            }
            current = value.map(|v| (x, v));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use spatial_id::SingleId;
    use spatial_id::geometry::{Coordinate, Point};

    use super::*;

    const FILTER: CellFilter = CellFilter {
        bbox: None,
        min_samples: 1,
        min_range_m: 100.0,
        max_range_lte_m: 5000.0,
        max_range_nr_m: 2000.0,
    };

    fn cell(lon: f64, signal: &str) -> Cell {
        Cell::parse(&format!(
            "LTE,440,10,1,1,0,{lon},35.68,300,5,1,0,0,{signal}"
        ))
        .unwrap()
    }

    async fn value_at(map: &SpatialIdMap<i16>, lon: f64, z: u8) -> Option<i16> {
        let id: SingleId = Coordinate::new(35.68, lon, 0.5)
            .unwrap()
            .single_id(z)
            .unwrap();
        map.get(id).await.unwrap().next().map(|(_, v)| v)
    }

    /// 重なりは強い方、強さ不明だけの所は 0 で残る
    #[compio::test]
    async fn overlap_keeps_stronger_signal() {
        let dir = std::env::temp_dir().join(format!("opencellid-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("docomo-lte.sid");
        let z = 20;
        let writer = LayerWriter {
            zoom: z,
            f: 0,
            filter: FILTER,
        };

        // 西から 不明・-70・-100 の順に、それぞれ隣と重なるよう 0.004 度（約 360 m）ずつずらす
        let cells = [
            cell(139.760, "-100"),
            cell(139.756, "-70"),
            cell(139.752, "0"),
        ];
        writer.write(&path, &cells).await.unwrap();

        let map = SpatialIdMap::<i16>::open(&path).await.unwrap();
        assert_eq!(value_at(&map, 139.7495, z).await, Some(0));
        assert_eq!(value_at(&map, 139.7540, z).await, Some(-70));
        assert_eq!(value_at(&map, 139.7580, z).await, Some(-70));
        assert_eq!(value_at(&map, 139.7625, z).await, Some(-100));
        assert_eq!(value_at(&map, 139.7700, z).await, None);
        map.close().await.unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 入れ子・接する区間でも隙間と重なりを作らない
    #[test]
    fn envelope_splits_nested_and_touching_spans() {
        let row = [
            (0, [0, 9], (true, -100)),
            (0, [3, 5], (true, -60)),
            (0, [10, 12], (false, i16::MIN)),
        ];
        let out = LayerWriter::row_envelope(&row);
        assert_eq!(
            out,
            [([0, 2], -100), ([3, 5], -60), ([6, 9], -100), ([10, 12], 0)]
        );
    }
}
