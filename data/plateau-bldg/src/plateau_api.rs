use std::io::{self, Write};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use ureq::Agent;

pub struct PlateauClient {
    agent: Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CitySummary {
    pub pref: String,
    pub pref_code: String,
    pub city: String,
    pub city_code: String,
    #[serde(default)]
    pub feature_types: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CityBldgCatalog {
    pub city_code: String,
    pub city_name: String,
    pub year: u32,
    pub files: Vec<GmlFileSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GmlFileSpec {
    pub code: String,
    pub url: String,
    #[serde(rename = "fileSize", default)]
    pub file_size: u64,
}

impl GmlFileSpec {
    pub fn file_name(&self) -> String {
        self.url
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{}_bldg.gml", self.code))
    }
}

#[derive(Deserialize)]
struct DatasetsResponse {
    #[serde(default)]
    latest_citygml: Vec<CitySummary>,
}

#[derive(Deserialize)]
struct CityGmlResponse {
    #[serde(default)]
    cities: Vec<CityGmlEntry>,
}

#[derive(Deserialize)]
struct CityGmlEntry {
    #[serde(rename = "cityCode")]
    city_code: String,
    #[serde(rename = "cityName")]
    city_name: String,
    year: u32,
    #[serde(default)]
    files: CityGmlFiles,
}

#[derive(Default, Deserialize)]
struct CityGmlFiles {
    #[serde(default)]
    bldg: Vec<GmlFileSpec>,
}

impl PlateauClient {
    const BASE_URL: &str = "https://api.plateauview.mlit.go.jp";

    pub fn new() -> Self {
        let config = Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(300)))
            .build();
        Self {
            agent: config.into(),
        }
    }

    pub fn fetch_bldg_cities(&self) -> Result<Vec<CitySummary>> {
        let url = format!("{}/datacatalog/plateau-datasets", Self::BASE_URL);
        let resp: DatasetsResponse = self
            .agent
            .get(&url)
            .call()
            .with_context(|| format!("GET {url} に失敗しました"))?
            .body_mut()
            .read_json()
            .context("plateau-datasets の JSON パースに失敗しました")?;

        Ok(resp
            .latest_citygml
            .into_iter()
            .filter(|c| c.feature_types.iter().any(|t| t == "bldg"))
            .collect())
    }

    pub fn fetch_city_bldg_catalog(&self, city_code: &str) -> Result<Option<CityBldgCatalog>> {
        let url = format!(
            "{}/datacatalog/citygml/{city_code}?types=bldg",
            Self::BASE_URL
        );
        let resp: CityGmlResponse = self
            .agent
            .get(&url)
            .call()
            .with_context(|| format!("GET {url} に失敗しました"))?
            .body_mut()
            .read_json()
            .with_context(|| format!("citygml/{city_code} の JSON パースに失敗しました"))?;

        let latest = resp.cities.into_iter().max_by_key(|c| c.year);
        Ok(latest.map(|c| CityBldgCatalog {
            city_code: c.city_code,
            city_name: c.city_name,
            year: c.year,
            files: c.files.bldg,
        }))
    }

    pub fn download_to_writer(&self, url: &str, writer: &mut impl Write) -> Result<u64> {
        let mut response = self
            .agent
            .get(url)
            .call()
            .with_context(|| format!("ダウンロードに失敗しました: {url}"))?;
        let mut reader = response.body_mut().as_reader();
        let written = io::copy(&mut reader, writer)
            .with_context(|| format!("レスポンスの書き込みに失敗しました: {url}"))?;
        Ok(written)
    }
}
