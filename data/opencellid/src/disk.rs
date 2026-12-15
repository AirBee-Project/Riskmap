use std::f64::consts::PI;

/// あるズームのボクセルの 1 行分の区間。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Row {
    pub y: u32,
    pub x: [u32; 2],
}

/// 地表に置いた円。基地局のセルが電波を届ける範囲の近似。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Disk {
    pub lat: f64,
    pub lon: f64,
    pub radius_m: f64,
}

impl Disk {
    /// spatial-id の楕円体ではなく球で近似する。セルの位置と半径そのものが推定なので精度は足りる
    const EARTH_RADIUS_M: f64 = 6_371_008.8;

    /// 中心が円に入るボクセルを、北から順に行ごとの区間で返す。
    ///
    /// 円より小さいボクセルしかない粗いズームでは、中心を含むボクセル 1 つを返す。
    pub fn rows(&self, z: u8) -> Vec<Row> {
        let n = (1u64 << z) as f64;
        let max_index = (1u64 << z) - 1;
        let lat0 = self.lat.to_radians();
        let [y_first, y_last] = self.y_span(z);

        let mut rows = Vec::new();
        for y in y_first as u64..=y_last as u64 {
            let lat = tile_lat(y as f64 + 0.5, n);
            let dy = (lat - lat0) * Self::EARTH_RADIUS_M;
            if dy.abs() > self.radius_m {
                continue;
            }
            let half_width = (self.radius_m.powi(2) - dy.powi(2)).sqrt();
            let dlon = (half_width / (Self::EARTH_RADIUS_M * lat.cos())).to_degrees();
            let x_first = (tile_x(self.lon - dlon, n) - 0.5).ceil().max(0.0) as u64;
            let x_last = (tile_x(self.lon + dlon, n) - 0.5).floor();
            if x_last < x_first as f64 {
                continue;
            }
            let x_last = (x_last as u64).min(max_index);
            rows.push(Row {
                y: y as u32,
                x: [x_first as u32, x_last as u32],
            });
        }
        if rows.is_empty() {
            let x = (tile_x(self.lon, n) as u64).min(max_index) as u32;
            let y = (tile_y(lat0, n) as u64).min(max_index) as u32;
            rows.push(Row { y, x: [x, x] });
        }
        rows
    }

    /// [`rows`](Self::rows) が返す行の y の範囲。行を作らずに並べ替えに使う
    pub fn y_span(&self, z: u8) -> [u32; 2] {
        let n = (1u64 << z) as f64;
        let max_index = (1u64 << z) - 1;
        let lat0 = self.lat.to_radians();
        let dlat = self.radius_m / Self::EARTH_RADIUS_M;
        let first = (tile_y(lat0 + dlat, n) - 0.5).ceil().max(0.0) as u64;
        let last = (tile_y(lat0 - dlat, n) - 0.5).floor().max(0.0) as u64;
        let center = (tile_y(lat0, n) as u64).min(max_index);
        [
            first.min(center) as u32,
            last.min(max_index).max(center) as u32,
        ]
    }
}

fn tile_x(lon: f64, n: f64) -> f64 {
    (lon + 180.0) / 360.0 * n
}

fn tile_y(lat_rad: f64, n: f64) -> f64 {
    (1.0 - lat_rad.tan().asinh() / PI) / 2.0 * n
}

fn tile_lat(y: f64, n: f64) -> f64 {
    (PI * (1.0 - 2.0 * y / n)).sinh().atan()
}

#[cfg(test)]
mod tests {
    use spatial_id::geometry::{Coordinate, Point};

    use super::*;

    const TOKYO: Disk = Disk {
        lat: 35.681236,
        lon: 139.767125,
        radius_m: 300.0,
    };

    fn voxel_count(rows: &[Row]) -> u64 {
        rows.iter().map(|r| (r.x[1] - r.x[0] + 1) as u64).sum()
    }

    /// 中心を含むボクセルが spatial-id の変換と一致する
    #[test]
    fn center_voxel_matches_spatial_id() {
        let z = 22;
        let center = Coordinate::new(TOKYO.lat, TOKYO.lon, 0.0)
            .unwrap()
            .single_id(z)
            .unwrap();
        let rows = TOKYO.rows(z);
        let row = rows.iter().find(|r| r.y == center.y()).unwrap();
        assert!((row.x[0]..=row.x[1]).contains(&center.x()));
    }

    /// 塗った面積が円の面積と 2% 以内で合う
    #[test]
    fn covered_area_matches_circle() {
        let z = 24;
        let rows = TOKYO.rows(z);
        let voxel_m =
            2.0 * PI * Disk::EARTH_RADIUS_M * TOKYO.lat.to_radians().cos() / (1u64 << z) as f64;
        let area = voxel_count(&rows) as f64 * voxel_m * voxel_m;
        let expected = PI * TOKYO.radius_m.powi(2);
        assert!((area / expected - 1.0).abs() < 0.02, "{area} vs {expected}");
    }

    /// ボクセルより小さい円でも中心の 1 つを返す
    #[test]
    fn tiny_disk_keeps_center_voxel() {
        let rows = TOKYO.rows(10);
        assert_eq!(rows.len(), 1);
        assert_eq!(voxel_count(&rows), 1);
    }

    /// 経度 180 度付近でも範囲外の x を作らない
    #[test]
    fn clamps_at_antimeridian() {
        let disk = Disk {
            lat: 0.0,
            lon: 179.9999,
            radius_m: 500.0,
        };
        let max = (1u32 << 20) - 1;
        assert!(disk.rows(20).iter().all(|r| r.x[1] <= max));
    }
}
