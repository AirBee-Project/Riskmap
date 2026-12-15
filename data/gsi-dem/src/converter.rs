use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use common::runlog;
use compio::runtime::Runtime;
use rayon::prelude::*;
use spatial_id::RangeId;
use spatial_id::collection::DiskValue;
use spatial_id::collection::disk::SpatialIdMap;
use spatial_id::geometry::CoverRangeIds;
use spatial_id::geometry::format::Dem;

/// compact して、かかった時間とサイズをログに書く
async fn compact_logged<V: DiskValue>(map: &mut SpatialIdMap<V>, label: &str) -> Result<()> {
    let before = map.file_size();
    let started = Instant::now();
    map.compact().await?;
    runlog::compacted(label, before, map.file_size(), started.elapsed());
    Ok(())
}

#[derive(Debug, Clone, Copy)]
pub struct CompactPolicy {
    pub min_bytes: u64,
    pub growth_ratio: f64,
}

impl CompactPolicy {
    pub fn should_compact(self, current_bytes: u64, last_compacted_bytes: u64) -> bool {
        if current_bytes < self.min_bytes {
            return false;
        }
        let threshold = ((last_compacted_bytes.max(1) as f64) * self.growth_ratio).ceil() as u64;
        current_bytes >= threshold
    }
}

enum WorkerCommand {
    Insert(Vec<RangeId>),
    Checkpoint,
    Finish,
}

pub struct DemSidWriter {
    zoom: u8,
    tx: SyncSender<WorkerCommand>,
    join: Option<JoinHandle<Result<()>>>,
}

impl DemSidWriter {
    pub const FILE_NAME: &str = "dem.sid";
    const QUEUE_BOUND: usize = 4;

    pub fn open(output_dir: &Path, zoom: u8, compact_policy: CompactPolicy) -> Result<Self> {
        fs::create_dir_all(output_dir).with_context(|| {
            format!(
                "出力ディレクトリの作成に失敗しました: {}",
                output_dir.display()
            )
        })?;
        let path = output_dir.join(Self::FILE_NAME);
        let (tx, rx) = mpsc::sync_channel::<WorkerCommand>(Self::QUEUE_BOUND);
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<()>>(1);
        let join = thread::Builder::new()
            .name("sid-dem".into())
            .spawn(move || -> Result<()> {
                let rt = match Runtime::new().context("compio ランタイムの起動に失敗しました")
                {
                    Ok(rt) => rt,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return Ok(());
                    }
                };
                rt.block_on(Self::run(rx, ready_tx, path, compact_policy))
            })
            .context("DEM ワーカーの起動に失敗しました")?;
        ready_rx
            .recv()
            .map_err(|_| anyhow!("DEM ワーカーの初期化中に異常終了しました"))??;
        Ok(Self {
            zoom,
            tx,
            join: Some(join),
        })
    }

    async fn run(
        rx: Receiver<WorkerCommand>,
        ready_tx: SyncSender<Result<()>>,
        path: PathBuf,
        compact_policy: CompactPolicy,
    ) -> Result<()> {
        let mut map = match SpatialIdMap::<()>::open(&path)
            .await
            .with_context(|| format!(".sid ファイルを開けませんでした: {}", path.display()))
        {
            Ok(map) => {
                let _ = ready_tx.send(Ok(()));
                map
            }
            Err(err) => {
                let _ = ready_tx.send(Err(err));
                return Ok(());
            }
        };
        let label = runlog::file_label(&path);
        let mut last_compacted_bytes = map.file_size();
        while let Ok(cmd) = rx.recv() {
            match cmd {
                WorkerCommand::Insert(ids) => {
                    for id in ids {
                        map.insert(id, ()).await?;
                    }
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        compact_logged(&mut map, &label).await?;
                        last_compacted_bytes = map.file_size();
                    }
                }
                WorkerCommand::Checkpoint => {
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        compact_logged(&mut map, &label).await?;
                        last_compacted_bytes = map.file_size();
                    } else {
                        map.commit().await?;
                    }
                }
                WorkerCommand::Finish => break,
            }
        }
        compact_logged(&mut map, &label).await?;
        map.close().await?;
        Ok(())
    }

    pub fn ingest_dems(&mut self, dems: &[Dem]) -> Result<usize> {
        let zoom = self.zoom;
        let ids: Vec<RangeId> = dems
            .par_iter()
            .map(|dem| {
                dem.cover_range_ids(zoom)
                    .map(|iter| iter.collect::<Vec<_>>())
                    .map_err(|e| anyhow!("DEM の空間ID変換に失敗しました: {e}"))
            })
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect();
        let count = ids.len();
        if !ids.is_empty() {
            self.send(WorkerCommand::Insert(ids))?;
        }
        Ok(count)
    }

    pub fn checkpoint(&mut self) -> Result<()> {
        self.send(WorkerCommand::Checkpoint)
    }

    pub fn finish(mut self) -> Result<()> {
        let _ = self.tx.send(WorkerCommand::Finish);
        let Some(join) = self.join.take() else {
            return Ok(());
        };
        join.join()
            .map_err(|_| anyhow!("DEM ワーカーがパニックしました"))?
    }

    fn send(&mut self, cmd: WorkerCommand) -> Result<()> {
        if self.tx.send(cmd).is_ok() {
            return Ok(());
        }
        if let Some(join) = self.join.take() {
            match join.join() {
                Ok(Err(err)) => return Err(err),
                Err(_) => return Err(anyhow!("DEM ワーカーがパニックしました")),
                Ok(Ok(())) => {}
            }
        }
        Err(anyhow!("DEM ワーカーが終了しました"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Demからdem.sidを生成して値なしの空間IDを読み戻せる
    #[test]
    fn ingest_dem_writes_sid_file() {
        let dem = Dem::new(
            35.680,
            139.760,
            35.681,
            139.761,
            2,
            2,
            [Some(10.0), Some(12.5), None, Some(8.0)],
        )
        .unwrap();

        let dir = std::env::temp_dir().join(format!("gsi-dem-sid-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let policy = CompactPolicy {
            min_bytes: 64 * 1024 * 1024,
            growth_ratio: 2.0,
        };
        let mut writer = DemSidWriter::open(&dir, 22, policy).unwrap();
        let count = writer.ingest_dems(&[dem]).unwrap();
        assert!(count > 0);
        writer.checkpoint().unwrap();
        writer.finish().unwrap();

        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let map = SpatialIdMap::<()>::open(dir.join(DemSidWriter::FILE_NAME))
                .await
                .unwrap();
            assert!(map.count().await.unwrap() > 0);
            map.close().await.unwrap();
        });

        let _ = fs::remove_dir_all(&dir);
    }
}
