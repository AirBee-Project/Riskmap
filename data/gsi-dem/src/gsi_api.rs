use std::f64::consts::PI;
use std::io::Cursor;
use std::str::FromStr;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use rayon::ThreadPoolBuilder;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use spatial_id::geometry::format::Dem;
use ureq::Agent;

#[derive(Debug, Clone, Copy)]
pub struct BBox {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
}

impl BBox {
    pub const JAPAN: Self = Self {
        south: 20.0,
        west: 122.0,
        north: 46.0,
        east: 154.0,
    };

    pub fn cache_key(self) -> String {
        format!(
            "{:.4}_{:.4}_{:.4}_{:.4}",
            self.south, self.west, self.north, self.east
        )
    }

    pub fn tile_range(self, z: u8) -> (u32, u32, u32, u32) {
        let (x_min, y_min) = lon_lat_to_tile(self.west, self.north, z);
        let (x_max, y_max) = lon_lat_to_tile(self.east, self.south, z);
        (x_min, x_max, y_min, y_max)
    }

    fn intersects_tile(self, tile: TileCoord) -> bool {
        let (s, w, n, e) = tile.bounds();
        !(e < self.west || w > self.east || n < self.south || s > self.north)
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
        if parts.len() != 4 {
            bail!("--bbox は 4 つの数値（south,west,north,east）で指定してください: {s}");
        }
        let bbox = Self {
            south: parts[0],
            west: parts[1],
            north: parts[2],
            east: parts[3],
        };
        if bbox.south >= bbox.north || bbox.west >= bbox.east {
            bail!("--bbox の範囲が不正です（south < north, west < east が必要）: {s}");
        }
        Ok(bbox)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TileCoord {
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

impl TileCoord {
    pub fn bounds(self) -> (f64, f64, f64, f64) {
        let n = (1u64 << self.z) as f64;
        let west = (self.x as f64 / n) * 360.0 - 180.0;
        let east = ((self.x + 1) as f64 / n) * 360.0 - 180.0;
        let north = (PI * (1.0 - 2.0 * (self.y as f64) / n))
            .sinh()
            .atan()
            .to_degrees();
        let south = (PI * (1.0 - 2.0 * ((self.y + 1) as f64) / n))
            .sinh()
            .atan()
            .to_degrees();
        (south, west, north, east)
    }

    pub fn children(self) -> [Self; 4] {
        let z = self.z + 1;
        let x = self.x * 2;
        let y = self.y * 2;
        [
            Self { z, x, y },
            Self { z, x: x + 1, y },
            Self { z, x, y: y + 1 },
            Self {
                z,
                x: x + 1,
                y: y + 1,
            },
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DemLayer {
    Dem5a,
    Dem5b,
    Dem5c,
    Dem10b,
}

impl DemLayer {
    pub const FIVE_METER: [Self; 3] = [Self::Dem5a, Self::Dem5b, Self::Dem5c];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dem5a => "dem5a_png",
            Self::Dem5b => "dem5b_png",
            Self::Dem5c => "dem5c_png",
            Self::Dem10b => "dem_png",
        }
    }
}

pub struct GsiClient {
    agent: Agent,
}

impl Default for GsiClient {
    fn default() -> Self {
        let config = Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(60)))
            .http_status_as_error(false)
            .build();
        Self {
            agent: config.into(),
        }
    }
}

impl GsiClient {
    const BASE_URL: &str = "https://cyberjapandata.gsi.go.jp/xyz";
    const DISCOVER_START_ZOOM: u8 = 8;
    const BASE_TILE_ZOOM: u8 = 14;
    const DISCOVER_CONCURRENCY: usize = 8;

    fn tile_url(layer: DemLayer, tile: TileCoord) -> String {
        format!(
            "{}/{}/{}/{}/{}.png",
            Self::BASE_URL,
            layer.as_str(),
            tile.z,
            tile.x,
            tile.y
        )
    }

    pub fn tile_exists(&self, layer: DemLayer, tile: TileCoord) -> Result<bool> {
        let url = Self::tile_url(layer, tile);
        let resp = self
            .agent
            .head(&url)
            .call()
            .with_context(|| format!("HEAD {url} に失敗しました"))?;
        match resp.status().as_u16() {
            200 => Ok(true),
            404 => Ok(false),
            code => bail!("HEAD {url} が予期しないステータス {code} を返しました"),
        }
    }

    pub fn fetch_tile_png(&self, layer: DemLayer, tile: TileCoord) -> Result<Option<Vec<u8>>> {
        let url = Self::tile_url(layer, tile);
        let mut resp = self
            .agent
            .get(&url)
            .call()
            .with_context(|| format!("GET {url} に失敗しました"))?;
        match resp.status().as_u16() {
            200 => {
                let bytes = resp
                    .body_mut()
                    .read_to_vec()
                    .with_context(|| format!("レスポンスの読み込みに失敗しました: {url}"))?;
                Ok(Some(bytes))
            }
            404 => Ok(None),
            code => bail!("GET {url} が予期しないステータス {code} を返しました"),
        }
    }

    /// `dem_png` を z=8 から z=14 へ四分木探索し、bbox 内の実在する陸地タイルを列挙する。
    pub fn discover_land_tiles(&self, bbox: BBox) -> Result<Vec<TileCoord>> {
        let pool = ThreadPoolBuilder::new()
            .num_threads(Self::DISCOVER_CONCURRENCY)
            .build()
            .context("タイル探索スレッドプールの起動に失敗しました")?;

        let (x_min, x_max, y_min, y_max) = bbox.tile_range(Self::DISCOVER_START_ZOOM);
        let mut frontier: Vec<TileCoord> = Vec::new();
        for x in x_min..=x_max {
            for y in y_min..=y_max {
                frontier.push(TileCoord {
                    z: Self::DISCOVER_START_ZOOM,
                    x,
                    y,
                });
            }
        }

        for z in Self::DISCOVER_START_ZOOM..=Self::BASE_TILE_ZOOM {
            let existing: Vec<TileCoord> = pool.install(|| {
                frontier
                    .par_iter()
                    .map(|&tile| {
                        let exists = self.tile_exists(DemLayer::Dem10b, tile)?;
                        Ok(exists.then_some(tile))
                    })
                    .collect::<Result<Vec<_>>>()
            })?
            .into_iter()
            .flatten()
            .collect();

            if z == Self::BASE_TILE_ZOOM {
                return Ok(existing);
            }
            frontier = existing
                .into_iter()
                .flat_map(|t| t.children())
                .filter(|&c| bbox.intersects_tile(c))
                .collect();
        }
        Ok(Vec::new())
    }
}

/// 国土地理院の標高 PNG（256x256）をデコードし、`spatial-id` の `Dem` へ変換する。
pub fn decode_dem_png(bytes: &[u8], tile: TileCoord) -> Result<Dem> {
    let (width, height, altitudes) = decode_elevation_grid(bytes)?;
    let (south, west, north, east) = tile.bounds();
    Dem::new(south, west, north, east, width, height, altitudes)
        .map_err(|e| anyhow!("Dem の構築に失敗しました ({tile:?}): {e}"))
}

/// 親タイル（256x256）の指定象限（0:北西, 1:北東, 2:南西, 3:南東）を切り出して `Dem` にする。
pub fn decode_dem_png_quadrant(
    bytes: &[u8],
    child_tile: TileCoord,
    quadrant: usize,
) -> Result<Dem> {
    let (width, height, altitudes) = decode_elevation_grid(bytes)?;
    let half_w = width / 2;
    let half_h = height / 2;
    let x_off = (quadrant % 2) * half_w;
    let y_off = (quadrant / 2) * half_h;
    let mut sub = Vec::with_capacity(half_w * half_h);
    for row in 0..half_h {
        let start = (y_off + row) * width + x_off;
        sub.extend_from_slice(&altitudes[start..start + half_w]);
    }
    let (south, west, north, east) = child_tile.bounds();
    Dem::new(south, west, north, east, half_w, half_h, sub)
        .map_err(|e| anyhow!("象限 Dem の構築に失敗しました ({child_tile:?}): {e}"))
}

fn decode_elevation_grid(bytes: &[u8]) -> Result<(usize, usize, Vec<Option<f64>>)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .context("標高 PNG のヘッダ読み込みに失敗しました")?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .context("標高 PNG のデコードに失敗しました")?;
    let data = &buf[..info.buffer_size()];
    let width = info.width as usize;
    let height = info.height as usize;

    let stride = match info.color_type {
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        other => bail!("未対応の PNG カラー形式です: {other:?}"),
    };

    let mut altitudes = Vec::with_capacity(width * height);
    for px in data.chunks_exact(stride) {
        altitudes.push(decode_elevation_pixel(px[0], px[1], px[2]));
    }
    Ok((width, height, altitudes))
}

fn decode_elevation_pixel(r: u8, g: u8, b: u8) -> Option<f64> {
    let x = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
    const NO_DATA: u32 = 1 << 23;
    if x == NO_DATA {
        None
    } else if x < NO_DATA {
        Some((x as f64) * 0.01)
    } else {
        Some(((x as i64) - (1i64 << 24)) as f64 * 0.01)
    }
}

fn lon_lat_to_tile(lon: f64, lat: f64, z: u8) -> (u32, u32) {
    let n = (1u64 << z) as f64;
    let x = (((lon + 180.0) / 360.0) * n).floor().clamp(0.0, n - 1.0) as u32;
    let lat_rad = lat.to_radians();
    let y = ((1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / PI) * 0.5 * n)
        .floor()
        .clamp(0.0, n - 1.0) as u32;
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 標高PNGのRGB値が正・負・欠損値として正しくデコードされる
    #[test]
    fn decodes_gsi_elevation_pixels() {
        assert_eq!(decode_elevation_pixel(0, 0, 0), Some(0.0));
        assert_eq!(decode_elevation_pixel(0, 3, 232), Some(10.0));
        assert_eq!(decode_elevation_pixel(128, 0, 0), None);
        assert_eq!(decode_elevation_pixel(255, 255, 156), Some(-1.0));
    }

    /// 東京付近のタイル座標から経緯度範囲を正しく逆算できる
    #[test]
    fn tile_bounds_covers_tokyo_station() {
        let (x, y) = lon_lat_to_tile(139.7671, 35.6812, 14);
        let tile = TileCoord { z: 14, x, y };
        let (s, w, n, e) = tile.bounds();
        assert!(s <= 35.6812 && 35.6812 <= n);
        assert!(w <= 139.7671 && 139.7671 <= e);
    }
}
