use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use object_store::aws::AmazonS3Builder;
use object_store::buffered::BufWriter;
use object_store::path::Path as ObjectPath;
use object_store::{ObjectStore, PutPayload};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::runtime::Builder;
use tokio::task::JoinSet;

use crate::runlog::{self, Progress, Unit};

pub struct S3Uploader {
    store: Arc<dyn ObjectStore>,
    prefix: Option<String>,
}

impl S3Uploader {
    const CHUNK_BYTES: usize = 8 * 1024 * 1024;
    const MAX_CONCURRENCY: usize = 4;

    /// `S3_BUCKET` が設定されている場合のみ S3 アップローダを構築する。
    pub fn from_env() -> Result<Option<Self>> {
        let Ok(bucket) = std::env::var("S3_BUCKET") else {
            return Ok(None);
        };
        if bucket.is_empty() {
            return Ok(None);
        }
        let prefix = std::env::var("S3_PREFIX").ok().filter(|s| !s.is_empty());
        let endpoint = std::env::var("AWS_ENDPOINT_URL")
            .ok()
            .filter(|s| !s.is_empty());
        let region = std::env::var("AWS_REGION")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| endpoint.as_ref().map(|_| "us-east-1".to_owned()));

        let mut builder = AmazonS3Builder::from_env().with_bucket_name(&bucket);
        if let Some(region) = region {
            builder = builder.with_region(region);
        }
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
        Ok(Some(Self {
            store: Arc::new(store),
            prefix,
        }))
    }

    /// 変換開始前に S3 への接続・認証・書き込み・削除権限を実通信で検証する。
    pub fn verify(&self) -> Result<()> {
        let rt = Builder::new_current_thread()
            .enable_all()
            .build()
            .context("S3 検証用ランタイムの起動に失敗しました")?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let probe_name = format!(".probe-{}-{nanos}", std::process::id());
        let key = Self::object_key(self.prefix.as_deref(), &probe_name);
        let path = ObjectPath::from(key.as_str());

        rt.block_on(async {
            self.store
                .put(&path, PutPayload::from_static(b"probe"))
                .await
                .with_context(|| format!("S3 の事前書き込み検証に失敗しました (key={key})"))?;
            self.store.delete(&path).await.with_context(|| {
                format!("S3 の事前検証オブジェクト削除に失敗しました (key={key})")
            })?;
            Ok(())
        })
    }

    /// ファイルを並行してアップロードする。進み具合はバイト数で `progress` 行に出す。
    pub fn upload_files(&self, files: &[(PathBuf, String)]) -> Result<()> {
        let rt = Builder::new_multi_thread()
            .enable_all()
            .build()
            .context("S3 アップロード用ランタイムの起動に失敗しました")?;

        let sizes: Vec<u64> = files
            .iter()
            .map(|(path, _)| std::fs::metadata(path).map_or(0, |m| m.len()))
            .collect();
        let mut progress = Progress::new(Unit::Bytes, sizes.iter().sum());
        let sent = Arc::new(AtomicU64::new(0));

        rt.block_on(async {
            let mut join_set = JoinSet::new();
            let mut pending = files.iter().zip(&sizes);
            let mut reported = 0u64;
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            loop {
                while join_set.len() < Self::MAX_CONCURRENCY {
                    let Some(((local_path, file_name), &size)) = pending.next() else {
                        break;
                    };
                    let store = Arc::clone(&self.store);
                    let sent = Arc::clone(&sent);
                    let local_path = local_path.clone();
                    let key = Self::object_key(self.prefix.as_deref(), file_name);
                    join_set.spawn(async move {
                        let started = Instant::now();
                        Self::upload_one(store, &local_path, &key, &sent).await?;
                        Ok::<_, anyhow::Error>((key, size, started.elapsed()))
                    });
                }
                if join_set.is_empty() {
                    break;
                }
                tokio::select! {
                    res = join_set.join_next() => {
                        if let Some(res) = res {
                            let (key, size, took) =
                                res.context("アップロードタスクがパニックしました")??;
                            runlog::item("upload")
                                .kv("key", key)
                                .bytes("size", size)
                                .took(took)
                                .emit();
                        }
                    }
                    _ = tick.tick() => {}
                }
                let now = sent.load(Ordering::Relaxed);
                if let Some(line) = progress.advance(now.saturating_sub(reported)) {
                    line.emit();
                }
                reported = now;
            }
            Ok(())
        })
    }

    async fn upload_one(
        store: Arc<dyn ObjectStore>,
        local_path: &Path,
        key: &str,
        sent: &AtomicU64,
    ) -> Result<()> {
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
            sent.fetch_add(n as u64, Ordering::Relaxed);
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
