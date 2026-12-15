use std::collections::HashSet;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use clap::ValueEnum;
use common::runlog;
use compio::runtime::Runtime;
use rayon::prelude::*;
use spatial_id::SingleId;
use spatial_id::collection::DiskValue;
use spatial_id::collection::disk::SpatialIdMap;
use spatial_id::geometry::format::plateau::tran::{
    RailwayFunction, RoadSectionType, RoadWidthType, SquareFunction, TrackFunction, TranAttribute,
    TranClass, TranFile, TranFunction, TranUsage, Transportation,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum AttrKind {
    Class,
    Function,
    RailwayFunction,
    SquareFunction,
    TrackFunction,
    Usage,
    SectionType,
    WidthType,
    NumberOfLanes,
    CityCode,
    PrefectureCode,
}

impl AttrKind {
    pub const ALL: &[Self] = &[
        Self::Class,
        Self::Function,
        Self::RailwayFunction,
        Self::SquareFunction,
        Self::TrackFunction,
        Self::Usage,
        Self::SectionType,
        Self::WidthType,
        Self::NumberOfLanes,
        Self::CityCode,
        Self::PrefectureCode,
    ];

    pub fn file_name(self) -> &'static str {
        match self {
            Self::Class => "class.sid",
            Self::Function => "function.sid",
            Self::RailwayFunction => "railway_function.sid",
            Self::SquareFunction => "square_function.sid",
            Self::TrackFunction => "track_function.sid",
            Self::Usage => "usage.sid",
            Self::SectionType => "section_type.sid",
            Self::WidthType => "width_type.sid",
            Self::NumberOfLanes => "number_of_lanes.sid",
            Self::CityCode => "city_code.sid",
            Self::PrefectureCode => "prefecture_code.sid",
        }
    }

    fn spawn_worker(
        self,
        output_dir: &Path,
        compact_policy: CompactPolicy,
    ) -> Result<WorkerHandle> {
        let path = output_dir.join(self.file_name());
        match self {
            Self::Class => WorkerHandle::spawn(self, path, compact_policy, |a| a.class),
            Self::Function => WorkerHandle::spawn(self, path, compact_policy, |a| a.function),
            Self::RailwayFunction => {
                WorkerHandle::spawn(self, path, compact_policy, |a| a.railway_function)
            }
            Self::SquareFunction => {
                WorkerHandle::spawn(self, path, compact_policy, |a| a.square_function)
            }
            Self::TrackFunction => {
                WorkerHandle::spawn(self, path, compact_policy, |a| a.track_function)
            }
            Self::Usage => WorkerHandle::spawn(self, path, compact_policy, |a| a.usage),
            Self::SectionType => {
                WorkerHandle::spawn(self, path, compact_policy, |a| a.section_type)
            }
            Self::WidthType => WorkerHandle::spawn(self, path, compact_policy, |a| a.width_type),
            Self::NumberOfLanes => {
                WorkerHandle::spawn(self, path, compact_policy, |a| a.number_of_lanes)
            }
            Self::CityCode => {
                WorkerHandle::spawn(self, path, compact_policy, |a| Some(a.city.code.clone()))
            }
            Self::PrefectureCode => WorkerHandle::spawn(self, path, compact_policy, |a| {
                Some(a.city.pref_code.clone())
            }),
        }
    }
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

/// 交通の GML は自治体コードを持たないため、取得元の自治体から付与する
#[derive(Debug, Clone)]
pub struct CityCodes {
    pub code: String,
    pub pref_code: String,
}

/// 元の XML ツリーを保持し続けないよう、出力に必要な属性だけを抜き出した軽量表現
struct ExtractedAttrs {
    class: Option<TranClass>,
    function: Option<TranFunction>,
    railway_function: Option<RailwayFunction>,
    square_function: Option<SquareFunction>,
    track_function: Option<TrackFunction>,
    usage: Option<TranUsage>,
    section_type: Option<RoadSectionType>,
    width_type: Option<RoadWidthType>,
    number_of_lanes: Option<u32>,
    city: Arc<CityCodes>,
}

impl ExtractedAttrs {
    fn new(attr: &TranAttribute, city: &Arc<CityCodes>) -> Self {
        Self {
            class: attr.class(),
            function: attr.function(),
            railway_function: attr.railway_function(),
            square_function: attr.square_function(),
            track_function: attr.track_function(),
            // 1つの空間IDには1値しか持てないため、複数指定時はコードが小さい（優先度の高い）緊急輸送道路の区分を残す
            usage: attr.usages().min(),
            section_type: attr.section_type(),
            width_type: attr.width_type(),
            number_of_lanes: attr.number_of_lanes(),
            city: Arc::clone(city),
        }
    }
}

type CoveredBatch = Vec<(ExtractedAttrs, Vec<SingleId>)>;

enum WorkerCommand {
    Insert(Arc<CoveredBatch>),
    Checkpoint,
    Finish,
}

/// 同時に compact できるのは全属性で1つだけ。
static COMPACT_GATE: Mutex<()> = Mutex::new(());

/// ほかの属性の compact が終わるのを待ってから compact し、解放したメモリを OS に返す。
///
/// compact は生きているページをすべてメモリに展開するため、属性ごとのワーカーが同時に走ると
/// その分が足し合わさって OOM になる。
#[allow(
    clippy::await_holding_lock,
    reason = "ワーカーごとに専用スレッドの単一ランタイムなので、待つ間スレッドを止めてよい"
)]
async fn compact_exclusive<V: DiskValue>(map: &mut SpatialIdMap<V>, label: &str) -> Result<()> {
    let _gate = COMPACT_GATE.lock().unwrap_or_else(PoisonError::into_inner);
    // 待ち時間を含めないよう、ゲートを取ってから測る
    let before = map.file_size();
    let started = Instant::now();
    let result = map.compact().await;
    release_freed_memory();
    result?;
    runlog::compacted(label, before, map.file_size(), started.elapsed());
    Ok(())
}

/// 解放したメモリを OS に返す。glibc は解放した領域を手元に残すので、呼ばないとプロセスのメモリが減らない。
fn release_freed_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim は使われていない領域を返すだけで、確保済みの領域には触れない
    unsafe {
        libc::malloc_trim(0);
    }
}

struct WorkerHandle {
    kind: AttrKind,
    tx: SyncSender<WorkerCommand>,
    join: Option<JoinHandle<Result<()>>>,
}

impl WorkerHandle {
    /// 未処理バッチがメモリを圧迫しないよう、ワーカーごとのキュー長を制限する
    const QUEUE_BOUND: usize = 2;

    fn spawn<V: DiskValue + 'static>(
        kind: AttrKind,
        path: PathBuf,
        compact_policy: CompactPolicy,
        pick: fn(&ExtractedAttrs) -> Option<V>,
    ) -> Result<Self> {
        let (tx, rx) = mpsc::sync_channel::<WorkerCommand>(Self::QUEUE_BOUND);
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<()>>(1);
        let join = thread::Builder::new()
            .name(format!("sid-{}", kind.file_name()))
            .spawn(move || -> Result<()> {
                let rt = match Runtime::new().context("compio ランタイムの起動に失敗しました")
                {
                    Ok(rt) => rt,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return Ok(());
                    }
                };
                rt.block_on(Self::run(rx, ready_tx, path, compact_policy, pick))
            })
            .with_context(|| format!("ワーカーの起動に失敗しました: {}", kind.file_name()))?;
        ready_rx
            .recv()
            .map_err(|_| anyhow!("ワーカーの初期化中に異常終了しました: {}", kind.file_name()))??;
        Ok(Self {
            kind,
            tx,
            join: Some(join),
        })
    }

    async fn run<V: DiskValue>(
        rx: Receiver<WorkerCommand>,
        ready_tx: SyncSender<Result<()>>,
        path: PathBuf,
        compact_policy: CompactPolicy,
        pick: fn(&ExtractedAttrs) -> Option<V>,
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
        let label = path.file_name().map_or_else(
            || path.display().to_string(),
            |n| n.to_string_lossy().into_owned(),
        );
        let mut last_compacted_bytes = map.file_size();
        while let Ok(cmd) = rx.recv() {
            match cmd {
                WorkerCommand::Insert(batch) => {
                    for (attrs, ids) in batch.iter() {
                        if let Some(value) = pick(attrs) {
                            map.insert(ids, value).await?;
                        }
                    }
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        compact_exclusive(&mut map, &label).await?;
                        last_compacted_bytes = map.file_size();
                    }
                }
                WorkerCommand::Checkpoint => {
                    if compact_policy.should_compact(map.file_size(), last_compacted_bytes) {
                        compact_exclusive(&mut map, &label).await?;
                        last_compacted_bytes = map.file_size();
                    } else {
                        map.commit().await?;
                    }
                }
                WorkerCommand::Finish => break,
            }
        }
        compact_exclusive(&mut map, &label).await?;
        map.close().await?;
        Ok(())
    }

    fn send(&mut self, cmd: WorkerCommand) -> Result<()> {
        if self.tx.send(cmd).is_ok() {
            return Ok(());
        }
        if let Some(join) = self.join.take() {
            match join.join() {
                Ok(Err(err)) => return Err(err),
                Err(_) => {
                    return Err(anyhow!(
                        "ワーカーがパニックしました: {}",
                        self.kind.file_name()
                    ));
                }
                Ok(Ok(())) => {}
            }
        }
        Err(anyhow!("ワーカーが終了しました: {}", self.kind.file_name()))
    }

    fn join(mut self) -> Result<()> {
        let Some(join) = self.join.take() else {
            return Ok(());
        };
        join.join()
            .map_err(|_| anyhow!("ワーカーがパニックしました: {}", self.kind.file_name()))?
    }
}

pub struct TranSidWriter {
    zoom: u8,
    workers: Vec<WorkerHandle>,
}

impl TranSidWriter {
    pub fn open(
        output_dir: &Path,
        zoom: u8,
        attrs: &[AttrKind],
        compact_policy: CompactPolicy,
    ) -> Result<Self> {
        fs::create_dir_all(output_dir).with_context(|| {
            format!(
                "出力ディレクトリの作成に失敗しました: {}",
                output_dir.display()
            )
        })?;
        let workers = attrs
            .iter()
            .map(|kind| kind.spawn_worker(output_dir, compact_policy))
            .collect::<Result<_>>()?;
        Ok(Self { zoom, workers })
    }

    pub fn ingest_gml_file(
        &mut self,
        path: &Path,
        city: &Arc<CityCodes>,
        max_features: Option<usize>,
    ) -> Result<usize> {
        let file = File::open(path)
            .with_context(|| format!("GML ファイルを開けませんでした: {}", path.display()))?;
        let tran_file = TranFile::from_reader(BufReader::new(file))
            .with_context(|| format!("GML のパースに失敗しました: {}", path.display()))?;
        self.ingest_features(&tran_file.transportations, city, max_features)
    }

    pub fn ingest_features(
        &mut self,
        features: &[Transportation],
        city: &Arc<CityCodes>,
        max_features: Option<usize>,
    ) -> Result<usize> {
        let limit = max_features.map_or(features.len(), |n| n.min(features.len()));
        let target = &features[..limit];
        let zoom = self.zoom;

        // 面の空間ID変換は重いため、地物ごとに1回だけ並列計算して全属性ワーカーへ共有する
        let batch: CoveredBatch = target
            .par_iter()
            .map(|t| {
                // 隣り合う面は境界の空間IDを共有するため、地物内で重複を除く
                let mut ids = HashSet::new();
                for surface in &t.surfaces {
                    ids.extend(
                        surface
                            .cover_single_ids(zoom)
                            .map_err(|e| anyhow!("空間ID変換に失敗しました: {e}"))?,
                    );
                }
                Ok((
                    ExtractedAttrs::new(&t.attribute, city),
                    ids.into_iter().collect(),
                ))
            })
            .filter_map(|res: Result<(ExtractedAttrs, Vec<SingleId>)>| match res {
                Ok((_, ids)) if ids.is_empty() => None,
                other => Some(other),
            })
            .collect::<Result<Vec<_>>>()?;

        if !batch.is_empty() {
            let shared = Arc::new(batch);
            for worker in &mut self.workers {
                worker.send(WorkerCommand::Insert(Arc::clone(&shared)))?;
            }
        }
        Ok(limit)
    }

    pub fn checkpoint(&mut self) -> Result<()> {
        for worker in &mut self.workers {
            worker.send(WorkerCommand::Checkpoint)?;
        }
        Ok(())
    }

    pub fn finish(self) -> Result<()> {
        for worker in &self.workers {
            let _ = worker.tx.send(WorkerCommand::Finish);
        }
        let mut first_err = None;
        for worker in self.workers {
            if let Err(err) = worker.join() {
                first_err.get_or_insert(err);
            }
        }
        first_err.map_or(Ok(()), Err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ファイルサイズが下限以上かつ倍率以上に増えた時のみcompactする
    #[test]
    fn compact_policy_triggers_on_min_bytes_and_ratio() {
        let policy = CompactPolicy {
            min_bytes: 64 * 1024 * 1024,
            growth_ratio: 2.0,
        };
        assert!(!policy.should_compact(63 * 1024 * 1024, 0));
        assert!(policy.should_compact(64 * 1024 * 1024, 0));
        assert!(!policy.should_compact(127 * 1024 * 1024, 64 * 1024 * 1024));
        assert!(policy.should_compact(128 * 1024 * 1024, 64 * 1024 * 1024));
    }

    /// 道路の属性と取得元の自治体コードを属性別.sidに書き出す
    #[test]
    fn ingest_minimal_citygml_writes_attribute_sids() {
        let gml = r#"<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0"
                xmlns:tran="http://www.opengis.net/citygml/transportation/2.0"
                xmlns:gml="http://www.opengis.net/gml"
                xmlns:uro="https://www.geospatial.jp/iur/uro/3.0">
  <core:cityObjectMember>
    <tran:Road gml:id="tran_test_1">
      <tran:class>1040</tran:class>
      <tran:function>4</tran:function>
      <tran:usage>5</tran:usage>
      <tran:usage>1</tran:usage>
      <tran:lod1MultiSurface>
        <gml:MultiSurface>
          <gml:surfaceMember>
            <gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>35.6812 139.7671 0 35.6812 139.7672 0 35.6813 139.7672 0 35.6813 139.7671 0 35.6812 139.7671 0</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>
          </gml:surfaceMember>
        </gml:MultiSurface>
      </tran:lod1MultiSurface>
    </tran:Road>
  </core:cityObjectMember>
</core:CityModel>"#;

        let dir =
            std::env::temp_dir().join(format!("plateau-tran-sid-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let tran_file: TranFile = gml.parse().unwrap();
        let city = Arc::new(CityCodes {
            code: "13101".into(),
            pref_code: "13".into(),
        });
        let attrs = [
            AttrKind::Usage,
            AttrKind::CityCode,
            AttrKind::RailwayFunction,
        ];
        let policy = CompactPolicy {
            min_bytes: 64 * 1024 * 1024,
            growth_ratio: 2.0,
        };
        let mut writer = TranSidWriter::open(&dir, 22, &attrs, policy).unwrap();
        let count = writer
            .ingest_features(&tran_file.transportations, &city, None)
            .unwrap();
        assert_eq!(count, 1);
        writer.checkpoint().unwrap();
        writer.finish().unwrap();

        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let usage_map = SpatialIdMap::<TranUsage>::open(dir.join("usage.sid"))
                .await
                .unwrap();
            let primary = TranUsage::PrimaryEmergencyTransportRoad;
            assert_eq!(
                usage_map.value_range().await.unwrap(),
                Some((primary, primary))
            );
            usage_map.close().await.unwrap();

            let city_map = SpatialIdMap::<String>::open(dir.join("city_code.sid"))
                .await
                .unwrap();
            assert!(city_map.count().await.unwrap() > 0);
            city_map.close().await.unwrap();

            // 道路には鉄道の種別がないため、空の.sidになる
            let railway_map =
                SpatialIdMap::<RailwayFunction>::open(dir.join("railway_function.sid"))
                    .await
                    .unwrap();
            assert_eq!(railway_map.count().await.unwrap(), 0);
            railway_map.close().await.unwrap();
        });

        assert!(!dir.join("class.sid").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
