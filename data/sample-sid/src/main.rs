//! 動作確認用の .sid を書き出す。配信中のファイルがなくても地図に何か出せるようにするためのもの。

use anyhow::Result;
use clap::Parser;
use spatial_id::collection::disk::SpatialIdMap;
use spatial_id::SingleId;

#[derive(Parser)]
struct Args {
    /// 書き出し先
    out: String,
    /// 空間IDのズームレベル
    #[arg(long, default_value_t = 20)]
    zoom: u8,
    /// 中心の経度・緯度
    #[arg(long, default_value_t = 139.767)]
    lon: f64,
    #[arg(long, default_value_t = 35.681)]
    lat: f64,
    /// 中心から何マスぶん埋めるか
    #[arg(long, default_value_t = 48)]
    radius: i64,
    /// 値を入れる高さ方向の範囲
    #[arg(long, default_value_t = 0)]
    f_min: i64,
    #[arg(long, default_value_t = 3)]
    f_max: i64,
}

/// 経度・緯度を、ズーム `z` のタイル座標に直す
fn tile_xy(lon: f64, lat: f64, z: u8) -> (i64, i64) {
    let n = (1u64 << z) as f64;
    let lat_rad = lat.to_radians();
    let x = (lon + 180.0) / 360.0 * n;
    let y = (1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) / 2.0 * n;
    (x as i64, y as i64)
}

#[compio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    let _ = std::fs::remove_file(&args.out);

    let (cx, cy) = tile_xy(args.lon, args.lat, args.zoom);
    let mut map: SpatialIdMap<u8> = SpatialIdMap::open(&args.out).await?;

    let r = args.radius;
    let mut count = 0u64;
    for dy in -r..=r {
        for dx in -r..=r {
            let distance = ((dx * dx + dy * dy) as f64).sqrt();
            if distance > r as f64 {
                continue;
            }
            // 中心ほど高く、縁で 0 になる値
            let value = (100.0 * (1.0 - distance / r as f64)).round() as u8;
            for f in args.f_min..=args.f_max {
                map.insert(
                    SingleId::new(args.zoom, f as i32, (cx + dx) as u32, (cy + dy) as u32)?,
                    value,
                )
                .await?;
                count += 1;
            }
        }
    }
    map.commit().await?;

    println!(
        "{} に {} 件書き出しました (zoom={}, 中心 {}/{})",
        args.out, count, args.zoom, cx, cy
    );
    Ok(())
}
