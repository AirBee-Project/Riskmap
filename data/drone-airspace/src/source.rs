use std::fs;
use std::path::Path;

use anyhow::{Context, Result, bail};
use clap::ValueEnum;
use serde::Deserialize;

use crate::raster::Rings;

/// 2024年度「無人航空機飛行計画データ」の各種空域情報の種類。
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum AirspaceKind {
    /// 空港等の周辺空域（進入表面・転移表面・水平表面などの範囲）
    Airport,
    /// 小型無人機等飛行禁止法の対象施設周辺地域
    YellowZone,
    /// 小型無人機等飛行禁止法の対象施設（空港の区域）
    RedZone,
}

impl AirspaceKind {
    pub const ALL: &[Self] = &[Self::Airport, Self::YellowZone, Self::RedZone];

    pub fn source_file(self) -> &'static str {
        match self {
            Self::Airport => "03_kakusyukuuikijyouhou_syuuhenkuuiki.geojson",
            Self::YellowZone => "04_kakusyukuuikijyouhou_yellowzone.geojson",
            Self::RedZone => "05_kakusyukuuikijyouhou_redzone.geojson",
        }
    }

    pub fn output_file(self) -> &'static str {
        match self {
            Self::Airport => "airport.sid",
            Self::YellowZone => "yellow_zone.sid",
            Self::RedZone => "red_zone.sid",
        }
    }
}

/// 名前の付いた区域1つ。
#[derive(Debug, Clone)]
pub struct Zone {
    pub name: String,
    pub polygons: Vec<Rings>,
}

impl Zone {
    /// 外周から穴を引いたおおよその面積（経緯度の二乗）。重なりの順番を決めるためだけに使う。
    pub fn approx_area(&self) -> f64 {
        self.polygons
            .iter()
            .map(|rings| {
                rings
                    .iter()
                    .enumerate()
                    .map(|(i, ring)| {
                        let a = shoelace(ring).abs();
                        if i == 0 { a } else { -a }
                    })
                    .sum::<f64>()
            })
            .sum()
    }
}

fn shoelace(ring: &[[f64; 2]]) -> f64 {
    ring.windows(2)
        .map(|w| w[0][0] * w[1][1] - w[1][0] * w[0][1])
        .sum::<f64>()
        / 2.0
}

#[derive(Deserialize)]
struct FeatureCollection {
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    properties: Properties,
    geometry: Option<Geometry>,
}

#[derive(Deserialize)]
struct Properties {
    name: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", content = "coordinates")]
enum Geometry {
    Polygon(Vec<Vec<Vec<f64>>>),
    MultiPolygon(Vec<Vec<Vec<Vec<f64>>>>),
}

/// GeoJSON（CRS84）を読み、区域の一覧にする。ジオメトリのない Feature は無視する。
pub fn read_zones(path: &Path) -> Result<Vec<Zone>> {
    let bytes = fs::read(path)
        .with_context(|| format!("GeoJSON の読み込みに失敗しました: {}", path.display()))?;
    parse_zones(&bytes)
        .with_context(|| format!("GeoJSON を解釈できませんでした: {}", path.display()))
}

pub fn parse_zones(bytes: &[u8]) -> Result<Vec<Zone>> {
    let collection: FeatureCollection = serde_json::from_slice(bytes)?;
    let mut zones = Vec::with_capacity(collection.features.len());
    for feature in collection.features {
        let polygons = match feature.geometry {
            None => continue,
            Some(Geometry::Polygon(rings)) => vec![to_rings(rings)?],
            Some(Geometry::MultiPolygon(polys)) => {
                polys.into_iter().map(to_rings).collect::<Result<_>>()?
            }
        };
        zones.push(Zone {
            name: feature.properties.name,
            polygons,
        });
    }
    Ok(zones)
}

fn to_rings(rings: Vec<Vec<Vec<f64>>>) -> Result<Rings> {
    rings
        .into_iter()
        .map(|ring| {
            ring.into_iter()
                .map(|p| match p.as_slice() {
                    [lon, lat, ..] => Ok([*lon, *lat]),
                    _ => bail!("座標の次元が足りません: {p:?}"),
                })
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Polygon と MultiPolygon を読み、geometry が null の Feature を飛ばす
    #[test]
    fn parses_polygon_and_multipolygon() {
        let json = br#"{
            "type": "FeatureCollection",
            "features": [
                { "type": "Feature", "properties": { "name": "A" },
                  "geometry": { "type": "Polygon", "coordinates": [[[0,0],[1,0],[1,1],[0,0]]] } },
                { "type": "Feature", "properties": { "name": "B" }, "geometry": null },
                { "type": "Feature", "properties": { "name": "C" },
                  "geometry": { "type": "MultiPolygon", "coordinates": [
                    [[[0,0],[2,0],[2,2],[0,2],[0,0]]],
                    [[[5,5],[6,5],[6,6],[5,5]]]
                  ] } }
            ]
        }"#;
        let zones = parse_zones(json).unwrap();
        assert_eq!(zones.len(), 2);
        assert_eq!(zones[0].name, "A");
        assert_eq!(zones[1].polygons.len(), 2);
        assert!(zones[1].approx_area() > zones[0].approx_area());
    }

    /// 同梱の3ファイルがすべて読める
    #[test]
    fn bundled_sources_parse() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("source");
        for kind in AirspaceKind::ALL {
            let zones = read_zones(&dir.join(kind.source_file())).unwrap();
            assert!(!zones.is_empty(), "{kind:?}");
        }
    }
}
