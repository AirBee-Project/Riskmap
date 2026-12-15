use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use anyhow::{Context, Result, anyhow};
use clap::ValueEnum;
use common::runlog;
use compio::runtime::Runtime;
use rayon::prelude::*;
use spatial_id::RangeId;
use spatial_id::collection::DiskValue;
use spatial_id::collection::disk::SpatialIdMap;
use spatial_id::geometry::CoverRangeIds;
use spatial_id::geometry::format::plateau::bldg::{
    AreaClassificationType, BldgAttribute, BldgClass, BldgFile, BldgUsage, Building,
    BuildingStructureType, FireproofStructureType, LandUseType, Lod1HeightType, RoofType,
    UrbanPlanType,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum AttrKind {
    Class,
    Usage,
    RoofType,
    StructureType,
    FireproofStructureType,
    UrbanPlanType,
    AreaClassificationType,
    LandUseType,
    Lod1HeightType,
    CityCode,
    PrefectureCode,
}

impl AttrKind {
    pub const ALL: &[Self] = &[
        Self::Class,
        Self::Usage,
        Self::RoofType,
        Self::StructureType,
        Self::FireproofStructureType,
        Self::UrbanPlanType,
        Self::AreaClassificationType,
        Self::LandUseType,
        Self::Lod1HeightType,
        Self::CityCode,
        Self::PrefectureCode,
    ];

    pub fn file_name(self) -> &'static str {
        match self {
            Self::Class => "class.sid",
            Self::Usage => "usage.sid",
            Self::RoofType => "roof_type.sid",
            Self::StructureType => "structure_type.sid",
            Self::FireproofStructureType => "fireproof_structure_type.sid",
            Self::UrbanPlanType => "urban_plan_type.sid",
            Self::AreaClassificationType => "area_classification_type.sid",
            Self::LandUseType => "land_use_type.sid",
            Self::Lod1HeightType => "lod1_height_type.sid",
            Self::CityCode => "city_code.sid",
            Self::PrefectureCode => "prefecture_code.sid",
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

/// 元の XML ツリーを保持し続けないよう、出力に必要な属性だけを抜き出した軽量表現
struct ExtractedAttrs {
    class: Option<BldgClass>,
    usage: Option<BldgUsage>,
    roof_type: Option<RoofType>,
    structure_type: Option<BuildingStructureType>,
    fireproof_structure_type: Option<FireproofStructureType>,
    urban_plan_type: Option<UrbanPlanType>,
    area_classification_type: Option<AreaClassificationType>,
    land_use_type: Option<LandUseType>,
    lod1_height_type: Option<Lod1HeightType>,
    city_code: Option<String>,
    prefecture_code: Option<String>,
}

impl From<&BldgAttribute> for ExtractedAttrs {
    fn from(attr: &BldgAttribute) -> Self {
        Self {
            class: attr.class(),
            usage: attr.usage(),
            roof_type: attr.roof_type(),
            structure_type: attr.structure_type(),
            fireproof_structure_type: attr.fireproof_structure_type(),
            urban_plan_type: attr.urban_plan_type(),
            area_classification_type: attr.area_classification_type(),
            land_use_type: attr.land_use_type(),
            lod1_height_type: attr.lod1_height_type(),
            city_code: attr.city_code().map(ToOwned::to_owned),
            prefecture_code: attr.prefecture_code().map(ToOwned::to_owned),
        }
    }
}

type CoveredBatch = Vec<(ExtractedAttrs, Vec<RangeId>)>;

enum WorkerCommand {
    Insert(Arc<CoveredBatch>),
    Checkpoint,
    Finish,
}

enum AttributeStore {
    Class(SpatialIdMap<BldgClass>),
    Usage(SpatialIdMap<BldgUsage>),
    RoofType(SpatialIdMap<RoofType>),
    StructureType(SpatialIdMap<BuildingStructureType>),
    FireproofStructureType(SpatialIdMap<FireproofStructureType>),
    UrbanPlanType(SpatialIdMap<UrbanPlanType>),
    AreaClassificationType(SpatialIdMap<AreaClassificationType>),
    LandUseType(SpatialIdMap<LandUseType>),
    Lod1HeightType(SpatialIdMap<Lod1HeightType>),
    CityCode(SpatialIdMap<String>),
    PrefectureCode(SpatialIdMap<String>),
}

impl AttributeStore {
    async fn open(kind: AttrKind, output_dir: &Path) -> Result<Self> {
        let path = output_dir.join(kind.file_name());
        let ctx = || format!(".sid ファイルを開けませんでした: {}", path.display());
        Ok(match kind {
            AttrKind::Class => Self::Class(SpatialIdMap::open(&path).await.with_context(ctx)?),
            AttrKind::Usage => Self::Usage(SpatialIdMap::open(&path).await.with_context(ctx)?),
            AttrKind::RoofType => {
                Self::RoofType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::StructureType => {
                Self::StructureType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::FireproofStructureType => {
                Self::FireproofStructureType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::UrbanPlanType => {
                Self::UrbanPlanType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::AreaClassificationType => {
                Self::AreaClassificationType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::LandUseType => {
                Self::LandUseType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::Lod1HeightType => {
                Self::Lod1HeightType(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::CityCode => {
                Self::CityCode(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
            AttrKind::PrefectureCode => {
                Self::PrefectureCode(SpatialIdMap::open(&path).await.with_context(ctx)?)
            }
        })
    }

    fn file_size(&self) -> u64 {
        match self {
            Self::Class(m) => m.file_size(),
            Self::Usage(m) => m.file_size(),
            Self::RoofType(m) => m.file_size(),
            Self::StructureType(m) => m.file_size(),
            Self::FireproofStructureType(m) => m.file_size(),
            Self::UrbanPlanType(m) => m.file_size(),
            Self::AreaClassificationType(m) => m.file_size(),
            Self::LandUseType(m) => m.file_size(),
            Self::Lod1HeightType(m) => m.file_size(),
            Self::CityCode(m) => m.file_size(),
            Self::PrefectureCode(m) => m.file_size(),
        }
    }

    async fn insert_batch(&mut self, batch: &CoveredBatch) -> Result<()> {
        match self {
            Self::Class(map) => Self::insert_all(map, batch, |a| a.class).await,
            Self::Usage(map) => Self::insert_all(map, batch, |a| a.usage).await,
            Self::RoofType(map) => Self::insert_all(map, batch, |a| a.roof_type).await,
            Self::StructureType(map) => Self::insert_all(map, batch, |a| a.structure_type).await,
            Self::FireproofStructureType(map) => {
                Self::insert_all(map, batch, |a| a.fireproof_structure_type).await
            }
            Self::UrbanPlanType(map) => Self::insert_all(map, batch, |a| a.urban_plan_type).await,
            Self::AreaClassificationType(map) => {
                Self::insert_all(map, batch, |a| a.area_classification_type).await
            }
            Self::LandUseType(map) => Self::insert_all(map, batch, |a| a.land_use_type).await,
            Self::Lod1HeightType(map) => Self::insert_all(map, batch, |a| a.lod1_height_type).await,
            Self::CityCode(map) => Self::insert_all(map, batch, |a| a.city_code.clone()).await,
            Self::PrefectureCode(map) => {
                Self::insert_all(map, batch, |a| a.prefecture_code.clone()).await
            }
        }
    }

    async fn insert_all<V: DiskValue + Clone>(
        map: &mut SpatialIdMap<V>,
        batch: &CoveredBatch,
        mut pick: impl FnMut(&ExtractedAttrs) -> Option<V>,
    ) -> Result<()> {
        for (attrs, ids) in batch {
            let Some(value) = pick(attrs) else {
                continue;
            };
            for &id in ids {
                map.insert(id, value.clone()).await?;
            }
        }
        Ok(())
    }

    async fn commit(&mut self) -> Result<()> {
        match self {
            Self::Class(m) => m.commit().await?,
            Self::Usage(m) => m.commit().await?,
            Self::RoofType(m) => m.commit().await?,
            Self::StructureType(m) => m.commit().await?,
            Self::FireproofStructureType(m) => m.commit().await?,
            Self::UrbanPlanType(m) => m.commit().await?,
            Self::AreaClassificationType(m) => m.commit().await?,
            Self::LandUseType(m) => m.commit().await?,
            Self::Lod1HeightType(m) => m.commit().await?,
            Self::CityCode(m) => m.commit().await?,
            Self::PrefectureCode(m) => m.commit().await?,
        }
        Ok(())
    }

    /// ほかの属性の compact が終わるのを待ってから compact し、解放したメモリを OS に返す。
    ///
    /// compact は生きているページをすべてメモリに展開するため、属性ごとのワーカーが同時に走ると
    /// その分が足し合わさって OOM になる。
    #[allow(
        clippy::await_holding_lock,
        reason = "ワーカーごとに専用スレッドの単一ランタイムなので、待つ間スレッドを止めてよい"
    )]
    async fn compact(&mut self, label: &str) -> Result<()> {
        let _gate = COMPACT_GATE.lock().unwrap_or_else(PoisonError::into_inner);
        // 待ち時間を含めないよう、ゲートを取ってから測る
        let before = self.file_size();
        let started = Instant::now();
        let result = self.compact_unguarded().await;
        release_freed_memory();
        result?;
        runlog::compacted(label, before, self.file_size(), started.elapsed());
        Ok(())
    }

    async fn compact_unguarded(&mut self) -> Result<()> {
        match self {
            Self::Class(m) => m.compact().await?,
            Self::Usage(m) => m.compact().await?,
            Self::RoofType(m) => m.compact().await?,
            Self::StructureType(m) => m.compact().await?,
            Self::FireproofStructureType(m) => m.compact().await?,
            Self::UrbanPlanType(m) => m.compact().await?,
            Self::AreaClassificationType(m) => m.compact().await?,
            Self::LandUseType(m) => m.compact().await?,
            Self::Lod1HeightType(m) => m.compact().await?,
            Self::CityCode(m) => m.compact().await?,
            Self::PrefectureCode(m) => m.compact().await?,
        }
        Ok(())
    }

    async fn finish(mut self, label: &str) -> Result<()> {
        self.compact(label).await?;
        match self {
            Self::Class(m) => m.close().await?,
            Self::Usage(m) => m.close().await?,
            Self::RoofType(m) => m.close().await?,
            Self::StructureType(m) => m.close().await?,
            Self::FireproofStructureType(m) => m.close().await?,
            Self::UrbanPlanType(m) => m.close().await?,
            Self::AreaClassificationType(m) => m.close().await?,
            Self::LandUseType(m) => m.close().await?,
            Self::Lod1HeightType(m) => m.close().await?,
            Self::CityCode(m) => m.close().await?,
            Self::PrefectureCode(m) => m.close().await?,
        }
        Ok(())
    }
}

/// 同時に compact できるのは全属性で1つだけ。
static COMPACT_GATE: Mutex<()> = Mutex::new(());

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

    fn spawn(kind: AttrKind, output_dir: PathBuf, compact_policy: CompactPolicy) -> Result<Self> {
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
                rt.block_on(async move {
                    let mut store = match AttributeStore::open(kind, &output_dir).await {
                        Ok(store) => {
                            let _ = ready_tx.send(Ok(()));
                            store
                        }
                        Err(err) => {
                            let _ = ready_tx.send(Err(err));
                            return Ok(());
                        }
                    };
                    let mut last_compacted_bytes = store.file_size();
                    while let Ok(cmd) = rx.recv() {
                        match cmd {
                            WorkerCommand::Insert(batch) => {
                                store.insert_batch(&batch).await?;
                                if compact_policy
                                    .should_compact(store.file_size(), last_compacted_bytes)
                                {
                                    store.compact(kind.file_name()).await?;
                                    last_compacted_bytes = store.file_size();
                                }
                            }
                            WorkerCommand::Checkpoint => {
                                if compact_policy
                                    .should_compact(store.file_size(), last_compacted_bytes)
                                {
                                    store.compact(kind.file_name()).await?;
                                    last_compacted_bytes = store.file_size();
                                } else {
                                    store.commit().await?;
                                }
                            }
                            WorkerCommand::Finish => {
                                store.finish(kind.file_name()).await?;
                                return Ok(());
                            }
                        }
                    }
                    store.finish(kind.file_name()).await
                })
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

pub struct BldgSidWriter {
    zoom: u8,
    workers: Vec<WorkerHandle>,
}

impl BldgSidWriter {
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
        let mut workers = Vec::with_capacity(attrs.len());
        for &kind in attrs {
            workers.push(WorkerHandle::spawn(
                kind,
                output_dir.to_path_buf(),
                compact_policy,
            )?);
        }
        Ok(Self { zoom, workers })
    }

    pub fn ingest_gml_file(&mut self, path: &Path, max_buildings: Option<usize>) -> Result<usize> {
        let file = File::open(path)
            .with_context(|| format!("GML ファイルを開けませんでした: {}", path.display()))?;
        let bldg_file = BldgFile::from_reader(BufReader::new(file))
            .with_context(|| format!("GML のパースに失敗しました: {}", path.display()))?;
        self.ingest_buildings(&bldg_file.buildings, max_buildings)
    }

    pub fn ingest_buildings(
        &mut self,
        buildings: &[Building],
        max_buildings: Option<usize>,
    ) -> Result<usize> {
        let limit = max_buildings.map_or(buildings.len(), |n| n.min(buildings.len()));
        let target = &buildings[..limit];
        let zoom = self.zoom;

        // 3D形状の空間ID変換は重いため、建物ごとに1回だけ並列計算して全属性ワーカーへ共有する
        let batch: CoveredBatch = target
            .par_iter()
            .map(|b| {
                let ids: Vec<RangeId> = b
                    .shape
                    .cover_range_ids(zoom)
                    .map_err(|e| anyhow!("空間ID変換に失敗しました: {e}"))?
                    .collect();
                Ok((ExtractedAttrs::from(&b.attribute), ids))
            })
            .filter_map(|res: Result<(ExtractedAttrs, Vec<RangeId>)>| match res {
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

    /// 最小のCityGMLから並列ワーカー経由で属性別.sidを生成できる
    #[test]
    fn ingest_minimal_citygml_writes_attribute_sids() {
        let (a, b) = (35.6812, 35.68125);
        let (c, d) = (139.7671, 139.76715);
        let h = 10.0;
        let ring = |pts: [(f64, f64, f64); 4]| {
            let mut s = String::from("<gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>");
            for (la, lo, al) in pts.iter().chain(std::iter::once(&pts[0])) {
                s += &format!("{la} {lo} {al} ");
            }
            s + "</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>"
        };
        let faces: String = [
            [(a, c, 0.0), (a, d, 0.0), (b, d, 0.0), (b, c, 0.0)],
            [(a, c, h), (b, c, h), (b, d, h), (a, d, h)],
            [(a, c, 0.0), (b, c, 0.0), (b, c, h), (a, c, h)],
            [(a, d, 0.0), (a, d, h), (b, d, h), (b, d, 0.0)],
            [(a, c, 0.0), (a, c, h), (a, d, h), (a, d, 0.0)],
            [(b, c, 0.0), (b, d, 0.0), (b, d, h), (b, c, h)],
        ]
        .into_iter()
        .map(ring)
        .collect();
        let gml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0"
                xmlns:bldg="http://www.opengis.net/citygml/building/2.0"
                xmlns:gml="http://www.opengis.net/gml"
                xmlns:uro="https://www.geospatial.jp/iur/uro/3.0">
  <core:cityObjectMember>
    <bldg:Building gml:id="bldg_test_1">
      <bldg:class>3001</bldg:class>
      <bldg:usage>402</bldg:usage>
      <uro:buildingIDAttribute>
        <uro:BuildingIDAttribute>
          <uro:prefecture>13</uro:prefecture>
          <uro:city>13101</uro:city>
        </uro:BuildingIDAttribute>
      </uro:buildingIDAttribute>
      <bldg:lod1Solid>
        <gml:Solid>
          <gml:exterior>
            <gml:CompositeSurface>{faces}</gml:CompositeSurface>
          </gml:exterior>
        </gml:Solid>
      </bldg:lod1Solid>
    </bldg:Building>
  </core:cityObjectMember>
</core:CityModel>"#
        );

        let dir =
            std::env::temp_dir().join(format!("plateau-bldg-sid-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let bldg_file: BldgFile = gml.parse().unwrap();
        let attrs = [AttrKind::Usage, AttrKind::CityCode];
        let policy = CompactPolicy {
            min_bytes: 64 * 1024 * 1024,
            growth_ratio: 2.0,
        };
        let mut writer = BldgSidWriter::open(&dir, 22, &attrs, policy).unwrap();
        let count = writer.ingest_buildings(&bldg_file.buildings, None).unwrap();
        assert_eq!(count, 1);
        writer.checkpoint().unwrap();
        writer.finish().unwrap();

        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let usage_map = SpatialIdMap::<BldgUsage>::open(dir.join("usage.sid"))
                .await
                .unwrap();
            assert!(usage_map.count().await.unwrap() > 0);
            usage_map.close().await.unwrap();

            let city_map = SpatialIdMap::<String>::open(dir.join("city_code.sid"))
                .await
                .unwrap();
            assert!(city_map.count().await.unwrap() > 0);
            city_map.close().await.unwrap();
        });

        assert!(!dir.join("class.sid").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
