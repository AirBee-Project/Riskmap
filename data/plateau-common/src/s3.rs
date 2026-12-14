use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};
use object_store::ObjectStore;
use object_store::aws::AmazonS3Builder;
use object_store::buffered::BufWriter;
use object_store::path::Path as ObjectPath;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::runtime::Builder;
use tokio::task::JoinSet;

#[derive(Debug, Clone)]
pub struct S3Config {
    pub bucket: String,
    pub prefix: Option<String>,
    pub endpoint: Option<String>,
    pub region: Option<String>,
}

pub struct S3Uploader {
    store: Arc<dyn ObjectStore>,
    prefix: Option<String>,
}

impl S3Uploader {
    const CHUNK_BYTES: usize = 8 * 1024 * 1024;
    const MAX_CONCURRENCY: usize = 4;

    pub fn new(config: &S3Config) -> Result<Self> {
        let mut builder = AmazonS3Builder::from_env().with_bucket_name(&config.bucket);
        if let Some(region) = &config.region {
            builder = builder.with_region(region);
        }
        let endpoint = config
            .endpoint
            .clone()
            .or_else(|| std::env::var("AWS_ENDPOINT_URL").ok());
        if let Some(endpoint) = endpoint {
            let allow_http = endpoint.starts_with("http://");
            builder = builder
                .with_endpoint(&endpoint)
                .with_virtual_hosted_style_request(false)
                .with_allow_http(allow_http);
        }
        let store = builder
            .build()
            .context("S3 クライアントの初期化に失敗しました")?;
        Ok(Self {
            store: Arc::new(store),
            prefix: config.prefix.clone(),
        })
    }

    pub fn upload_files(&self, files: &[(PathBuf, String)]) -> Result<()> {
        let rt = Builder::new_multi_thread()
            .enable_all()
            .build()
            .context("S3 アップロード用ランタイムの起動に失敗しました")?;

        rt.block_on(async {
            let mut join_set = JoinSet::new();
            for (local_path, file_name) in files {
                while join_set.len() >= Self::MAX_CONCURRENCY {
                    join_set
                        .join_next()
                        .await
                        .transpose()
                        .context("アップロードタスクがパニックしました")?
                        .transpose()?;
                }
                let store = Arc::clone(&self.store);
                let local_path = local_path.clone();
                let key = Self::object_key(self.prefix.as_deref(), file_name);
                join_set.spawn(async move {
                    Self::upload_one(store, &local_path, &key).await?;
                    println!("  - S3 アップロード完了: {key}");
                    Ok::<(), anyhow::Error>(())
                });
            }
            while let Some(res) = join_set.join_next().await {
                res.context("アップロードタスクがパニックしました")??;
            }
            Ok(())
        })
    }

    async fn upload_one(store: Arc<dyn ObjectStore>, local_path: &Path, key: &str) -> Result<()> {
        let object_path = ObjectPath::from(key);
        let mut file = File::open(local_path).await.with_context(|| {
            format!(
                "アップロード対象ファイルを開けませんでした: {}",
                local_path.display()
            )
        })?;
        // 数GB級の .sid でも単一PUT上限(5GB)を超えないようマルチパート対応の BufWriter を使う
        let mut writer = BufWriter::with_capacity(store, object_path, Self::CHUNK_BYTES);
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = file.read(&mut buf).await.with_context(|| {
                format!("ファイルの読み込みに失敗しました: {}", local_path.display())
            })?;
            if n == 0 {
                break;
            }
            writer
                .write_all(&buf[..n])
                .await
                .with_context(|| format!("S3 への書き込みに失敗しました: {key}"))?;
        }
        writer
            .shutdown()
            .await
            .with_context(|| format!("S3 アップロードの完了処理に失敗しました: {key}"))?;
        Ok(())
    }

    fn object_key(prefix: Option<&str>, file_name: &str) -> String {
        let trimmed = prefix
            .map(|p| p.trim_matches('/'))
            .filter(|p| !p.is_empty());
        match trimmed {
            Some(prefix) => format!("{prefix}/{file_name}"),
            None => file_name.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// S3プレフィックスの有無やスラッシュを正規化してキーを生成する
    #[test]
    fn object_key_normalizes_prefix_slashes() {
        assert_eq!(S3Uploader::object_key(None, "usage.sid"), "usage.sid");
        assert_eq!(S3Uploader::object_key(Some(""), "usage.sid"), "usage.sid");
        assert_eq!(S3Uploader::object_key(Some("/"), "usage.sid"), "usage.sid");
        assert_eq!(
            S3Uploader::object_key(Some("plateau/bldg"), "usage.sid"),
            "plateau/bldg/usage.sid"
        );
        assert_eq!(
            S3Uploader::object_key(Some("/plateau/bldg/"), "usage.sid"),
            "plateau/bldg/usage.sid"
        );
    }
}
