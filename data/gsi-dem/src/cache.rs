use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::gsi_api::{BBox, DemLayer, GsiClient, TileCoord};

pub struct DemCache {
    root: PathBuf,
    refresh_index: bool,
}

impl DemCache {
    pub fn new(root: PathBuf, refresh_index: bool) -> Self {
        Self {
            root,
            refresh_index,
        }
    }

    pub fn land_tiles(&self, client: &GsiClient, bbox: BBox) -> Result<Vec<TileCoord>> {
        let path = self
            .root
            .join("index")
            .join(format!("tiles_{}.json", bbox.cache_key()));
        if !self.refresh_index
            && let Some(cached) = Self::read_json(&path)?
        {
            return Ok(cached);
        }
        let tiles = client.discover_land_tiles(bbox)?;
        Self::write_json_atomic(&path, &tiles)?;
        Ok(tiles)
    }

    pub fn tile_png(
        &self,
        client: &GsiClient,
        layer: DemLayer,
        tile: TileCoord,
    ) -> Result<Option<PathBuf>> {
        let path = self
            .root
            .join("tiles")
            .join(layer.as_str())
            .join(tile.z.to_string())
            .join(tile.x.to_string())
            .join(format!("{}.png", tile.y));
        if Self::is_valid_file(&path) {
            return Ok(Some(path));
        }

        let Some(bytes) = client.fetch_tile_png(layer, tile)? else {
            return Ok(None);
        };
        if bytes.is_empty() {
            return Ok(None);
        }
        Self::write_bytes_atomic(&path, &bytes)?;
        Ok(Some(path))
    }

    fn is_valid_file(path: &Path) -> bool {
        fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0)
    }

    fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
        if !path.exists() {
            return Ok(None);
        }
        let content = fs::read_to_string(path)
            .with_context(|| format!("キャッシュの読み込みに失敗しました: {}", path.display()))?;
        let parsed = serde_json::from_str(&content)
            .with_context(|| format!("キャッシュの JSON パースに失敗しました: {}", path.display()))?;
        Ok(Some(parsed))
    }

    fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<()> {
        let bytes = serde_json::to_vec(value).context("JSON のシリアライズに失敗しました")?;
        Self::write_bytes_atomic(path, &bytes)
    }

    fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "キャッシュディレクトリの作成に失敗しました: {}",
                    parent.display()
                )
            })?;
        }
        let mut os = path.as_os_str().to_os_string();
        os.push(".tmp");
        let tmp_path = PathBuf::from(os);
        if let Err(err) = fs::write(&tmp_path, bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err).with_context(|| {
                format!("一時ファイルの書き込みに失敗しました: {}", tmp_path.display())
            });
        }
        fs::rename(&tmp_path, path)
            .with_context(|| format!("キャッシュの確定に失敗しました: {}", path.display()))?;
        Ok(())
    }
}
