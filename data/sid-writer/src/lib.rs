//! 1つの .sid ファイルへ値の型を問わず書き込む、データ変換ツール共通の書き込み処理。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread::{self, JoinHandle};

use anyhow::{Context, Result, anyhow, bail};
use compio::runtime::Runtime;
use spatial_id::RangeId;
use spatial_id::collection::DiskValue;
use spatial_id::collection::disk::SpatialIdMap;

/// 空間IDの高さ方向の上限（m）。ズーム `z` の f は `2^(25-z)` m ごとに区切られる。
const ALT_SPAN_M: f64 = 33_554_432.0;

/// 高さの範囲（m）を、ズーム `z` で重なる f の範囲に直す。
pub fn f_range(min_altitude: f64, max_altitude: f64, z: u8) -> Result<[i32; 2]> {
    if !min_altitude.is_finite() || !max_altitude.is_finite() || min_altitude >= max_altitude {
        bail!("高さの範囲が不正です: {min_altitude} m 〜 {max_altitude} m");
    }
    let per_m = (1u64 << z) as f64 / ALT_SPAN_M;
    let lo = (min_altitude * per_m).floor();
    let hi = (max_altitude * per_m).ceil() - 1.0;
    Ok([lo as i32, hi.max(lo) as i32])
}

/// ファイルがどこまで大きくなったら詰め直すかの基準。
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

impl Default for CompactPolicy {
    fn default() -> Self {
        Self {
            min_bytes: 64 * 1024 * 1024,
            growth_ratio: 2.0,
        }
    }
}

enum WorkerCommand<V> {
    Insert(Vec<(RangeId, V)>),
    Checkpoint,
    Finish,
}

/// 1つの .sid ファイルへ、専用スレッドの compio ランタイムで書き込む。
///
/// 同じ範囲に後から入れた値が残る。
pub struct SidWriter<V> {
    path: PathBuf,
    tx: SyncSender<WorkerCommand<V>>,
    join: Option<JoinHandle<Result<()>>>,
}

impl<V: DiskValue + Send + 'static> SidWriter<V> {
    const QUEUE_BOUND: usize = 4;

    /// `path` を開く（無ければ作る）。親ディレクトリも作る。
    pub fn open(path: impl Into<PathBuf>, compact_policy: CompactPolicy) -> Result<Self> {
        let path = path.into();
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            fs::create_dir_all(dir).with_context(|| {
                format!("出力ディレクトリの作成に失敗しました: {}", dir.display())
            })?;
        }
        let (tx, rx) = mpsc::sync_channel::<WorkerCommand<V>>(Self::QUEUE_BOUND);
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<()>>(1);
        let worker_path = path.clone();
        let join = thread::Builder::new()
            .name("sid-writer".into())
            .spawn(move || -> Result<()> {
                let rt = match Runtime::new().context("compio ランタイムの起動に失敗しました")
                {
                    Ok(rt) => rt,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return Ok(());
                    }
                };
                rt.block_on(Self::run(rx, ready_tx, worker_path, compact_policy))
            })
            .context(".sid 書き込みスレッドの起動に失敗しました")?;
        ready_rx
            .recv()
            .map_err(|_| anyhow!(".sid 書き込みスレッドが初期化中に異常終了しました"))??;
        Ok(Self {
            path,
            tx,
            join: Some(join),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    async fn run(
        rx: Receiver<WorkerCommand<V>>,
        ready_tx: SyncSender<Result<()>>,
        path: PathBuf,
        compact_policy: CompactPolicy,
    ) -> Result<()> {
        let mut map = match SpatialIdMap::<V>::open(&path)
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
        let mut last_compacted_bytes = map.file_size();
        while let Ok(cmd) = rx.recv() {
            match cmd {
                WorkerCommand::Insert(entries) => {
                    for (id, value) in entries {
                        map.insert(id, value).await?;
                    }
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        map.compact().await?;
                        last_compacted_bytes = map.file_size();
                    }
                }
                WorkerCommand::Checkpoint => {
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        map.compact().await?;
                        last_compacted_bytes = map.file_size();
                    } else {
                        map.commit().await?;
                    }
                }
                WorkerCommand::Finish => break,
            }
        }
        map.compact().await?;
        map.close().await?;
        Ok(())
    }

    /// 書き込みを予約する。前の予約が詰まっていれば待つ。
    pub fn insert(&mut self, entries: Vec<(RangeId, V)>) -> Result<()> {
        if entries.is_empty() {
            return Ok(());
        }
        self.send(WorkerCommand::Insert(entries))
    }

    /// それまでの書き込みをファイルに確定させる。
    pub fn checkpoint(&mut self) -> Result<()> {
        self.send(WorkerCommand::Checkpoint)
    }

    /// 詰め直して閉じ、書き込みスレッドの終了を待つ。
    pub fn finish(mut self) -> Result<()> {
        let _ = self.tx.send(WorkerCommand::Finish);
        let Some(join) = self.join.take() else {
            return Ok(());
        };
        join.join()
            .map_err(|_| anyhow!(".sid 書き込みスレッドがパニックしました"))?
    }

    fn send(&mut self, cmd: WorkerCommand<V>) -> Result<()> {
        if self.tx.send(cmd).is_ok() {
            return Ok(());
        }
        if let Some(join) = self.join.take() {
            match join.join() {
                Ok(Err(err)) => return Err(err),
                Err(_) => return Err(anyhow!(".sid 書き込みスレッドがパニックしました")),
                Ok(Ok(())) => {}
            }
        }
        Err(anyhow!(".sid 書き込みスレッドが終了しました"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 高さの範囲は、ズーム 25 では 1 m ごとの f になる
    #[test]
    fn f_range_at_zoom_25_is_one_meter() {
        assert_eq!(f_range(0.0, 150.0, 25).unwrap(), [0, 149]);
        assert_eq!(f_range(-10.0, 1000.0, 25).unwrap(), [-10, 999]);
        assert_eq!(f_range(0.0, 150.0, 20).unwrap(), [0, 4]);
        assert!(f_range(10.0, 10.0, 25).is_err());
    }

    /// 重なる範囲に後から入れた値が残り、ファイルから読み戻せる
    #[test]
    fn later_insert_overwrites_overlap() {
        let dir = std::env::temp_dir().join(format!("sid-writer-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("test.sid");

        let mut writer = SidWriter::<String>::open(&path, CompactPolicy::default()).unwrap();
        writer
            .insert(vec![(
                RangeId::new(20, [0, 3], [10, 19], [5, 5]).unwrap(),
                "大".to_owned(),
            )])
            .unwrap();
        writer
            .insert(vec![(
                RangeId::new(20, [0, 3], [12, 13], [5, 5]).unwrap(),
                "小".to_owned(),
            )])
            .unwrap();
        writer.finish().unwrap();

        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let map = SpatialIdMap::<String>::open(&path).await.unwrap();
            let inner: Vec<String> = map
                .get(RangeId::new(20, 0, 12, 5).unwrap())
                .await
                .unwrap()
                .map(|(_, v)| v)
                .collect();
            assert_eq!(inner, vec!["小".to_owned()]);
            let outer: Vec<String> = map
                .get(RangeId::new(20, 3, 18, 5).unwrap())
                .await
                .unwrap()
                .map(|(_, v)| v)
                .collect();
            assert_eq!(outer, vec!["大".to_owned()]);
            map.close().await.unwrap();
        });
        let _ = fs::remove_dir_all(&dir);
    }
}
