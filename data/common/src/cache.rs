use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::plateau_api::{CityCatalog, CitySummary, FeatureType, GmlFileSpec, PlateauClient};
use crate::runlog;

pub struct PlateauCache {
    root: PathBuf,
    refresh_api: bool,
    feature: FeatureType,
}

impl PlateauCache {
    pub fn new(root: PathBuf, refresh_api: bool, feature: FeatureType) -> Self {
        Self {
            root,
            refresh_api,
            feature,
        }
    }

    pub fn cities(&self, client: &PlateauClient) -> Result<Vec<CitySummary>> {
        let path = self.root.join("datasets.json");
        if !self.refresh_api
            && let Some(cached) = Self::read_json(&path)?
        {
            return Ok(cached);
        }
        let cities = client.fetch_cities(self.feature)?;
        Self::write_json_atomic(&path, &cities)?;
        Ok(cities)
    }

    pub fn city_catalog(
        &self,
        client: &PlateauClient,
        city_code: &str,
    ) -> Result<Option<CityCatalog>> {
        let path = self.root.join("cities").join(format!("{city_code}.json"));
        if !self.refresh_api
            && let Some(cached) = Self::read_json(&path)?
        {
            return Ok(cached);
        }
        let catalog = client.fetch_city_catalog(city_code, self.feature)?;
        Self::write_json_atomic(&path, &catalog)?;
        Ok(catalog)
    }

    pub fn gml_file(
        &self,
        client: &PlateauClient,
        city_code: &str,
        year: u32,
        spec: &GmlFileSpec,
    ) -> Result<PathBuf> {
        let path = self
            .root
            .join("gml")
            .join(city_code)
            .join(year.to_string())
            .join(spec.file_name(self.feature));

        if Self::is_valid_cached_file(&path)? {
            return Ok(path);
        }

        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "キャッシュディレクトリの作成に失敗しました: {}",
                    parent.display()
                )
            })?;
        }

        let tmp_path = Self::tmp_path(&path);
        let started = Instant::now();
        let download_result = (|| -> Result<u64> {
            let file = File::create(&tmp_path).with_context(|| {
                format!("一時ファイルの作成に失敗しました: {}", tmp_path.display())
            })?;
            let mut writer = BufWriter::new(file);
            let written = client.download_to_writer(&spec.url, &mut writer)?;
            Ok(written)
        })();

        match download_result {
            Ok(written) => {
                if written == 0 {
                    let _ = fs::remove_file(&tmp_path);
                    bail!("ダウンロード結果が空です ({})", spec.url);
                }
                fs::rename(&tmp_path, &path).with_context(|| {
                    format!("キャッシュの確定に失敗しました: {}", path.display())
                })?;
                runlog::item("download")
                    .kv("city", city_code)
                    .kv("file", spec.file_name(self.feature))
                    .bytes("size", written)
                    .took(started.elapsed())
                    .emit();
                Ok(path)
            }
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                Err(err)
            }
        }
    }

    // PLATEAU API の fileSize は実配信サイズとずれることがあるため、原子的リネーム済みの非空ファイルを有効とみなす
    fn is_valid_cached_file(path: &Path) -> Result<bool> {
        let Ok(meta) = fs::metadata(path) else {
            return Ok(false);
        };
        Ok(meta.is_file() && meta.len() > 0)
    }

    fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
        if !path.exists() {
            return Ok(None);
        }
        let content = fs::read_to_string(path)
            .with_context(|| format!("キャッシュの読み込みに失敗しました: {}", path.display()))?;
        let parsed = serde_json::from_str(&content).with_context(|| {
            format!("キャッシュの JSON パースに失敗しました: {}", path.display())
        })?;
        Ok(Some(parsed))
    }

    fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "キャッシュディレクトリの作成に失敗しました: {}",
                    parent.display()
                )
            })?;
        }
        let tmp_path = Self::tmp_path(path);
        let bytes = serde_json::to_vec(value).context("JSON のシリアライズに失敗しました")?;
        if let Err(err) = fs::write(&tmp_path, bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err).with_context(|| {
                format!(
                    "一時キャッシュの書き込みに失敗しました: {}",
                    tmp_path.display()
                )
            });
        }
        fs::rename(&tmp_path, path)
            .with_context(|| format!("キャッシュの確定に失敗しました: {}", path.display()))?;
        Ok(())
    }

    fn tmp_path(path: &Path) -> PathBuf {
        let mut os = path.as_os_str().to_os_string();
        os.push(".tmp");
        PathBuf::from(os)
    }
}

/// 処理済み GML キャッシュを指定容量以内に収めるため、古い順に逐次削除する。
pub struct GmlCacheEvictor {
    max_bytes: Option<u64>,
    retained: VecDeque<(PathBuf, u64)>,
    total_bytes: u64,
}

impl GmlCacheEvictor {
    pub fn new(max_bytes: Option<u64>) -> Self {
        Self {
            max_bytes,
            retained: VecDeque::new(),
            total_bytes: 0,
        }
    }

    pub fn on_processed(&mut self, path: PathBuf) {
        let Some(limit) = self.max_bytes else {
            return;
        };
        if limit == 0 {
            let _ = fs::remove_file(&path);
            return;
        }
        let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        // 単一ファイルだけで上限を超える場合は保持せず即削除する
        if size > limit {
            let _ = fs::remove_file(&path);
            return;
        }
        self.retained.push_back((path, size));
        self.total_bytes = self.total_bytes.saturating_add(size);
        while self.total_bytes > limit {
            let Some((old_path, old_size)) = self.retained.pop_front() else {
                break;
            };
            let _ = fs::remove_file(old_path);
            self.total_bytes = self.total_bytes.saturating_sub(old_size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 空でないファイルのみ有効なキャッシュと判定する
    #[test]
    fn valid_cached_file_requires_non_empty_file() {
        let dir = std::env::temp_dir().join(format!("plateau-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let file = dir.join("sample.gml");
        assert!(!PlateauCache::is_valid_cached_file(&file).unwrap());

        fs::write(&file, b"").unwrap();
        assert!(!PlateauCache::is_valid_cached_file(&file).unwrap());

        fs::write(&file, b"hello").unwrap();
        assert!(PlateauCache::is_valid_cached_file(&file).unwrap());

        let _ = fs::remove_dir_all(&dir);
    }

    /// JSONキャッシュの原子的書き込みと読み込みが一致する
    #[test]
    fn json_cache_roundtrip() {
        let dir = std::env::temp_dir().join(format!("plateau-json-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("nested").join("cities.json");

        let data = vec![CitySummary {
            pref: "東京都".into(),
            pref_code: "13".into(),
            city: "千代田区".into(),
            city_code: "13101".into(),
            feature_types: vec!["bldg".into()],
        }];
        PlateauCache::write_json_atomic(&path, &data).unwrap();
        let loaded: Vec<CitySummary> = PlateauCache::read_json(&path).unwrap().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].city_code, "13101");
        assert!(!PlateauCache::tmp_path(&path).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    /// キャッシュ上限0で即削除され上限指定時は古い順に削除される
    #[test]
    fn evictor_deletes_immediately_at_zero_and_evicts_oldest_over_limit() {
        let dir = std::env::temp_dir().join(format!("plateau-evict-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let f0 = dir.join("f0.gml");
        fs::write(&f0, b"12345").unwrap();
        let mut zero = GmlCacheEvictor::new(Some(0));
        zero.on_processed(f0.clone());
        assert!(!f0.exists());

        let f1 = dir.join("f1.gml");
        let f2 = dir.join("f2.gml");
        let f3 = dir.join("f3.gml");
        fs::write(&f1, b"12345").unwrap();
        fs::write(&f2, b"12345").unwrap();
        fs::write(&f3, b"12345").unwrap();

        let mut capped = GmlCacheEvictor::new(Some(10));
        capped.on_processed(f1.clone());
        capped.on_processed(f2.clone());
        assert!(f1.exists());
        assert!(f2.exists());

        capped.on_processed(f3.clone());
        assert!(!f1.exists());
        assert!(f2.exists());
        assert!(f3.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
