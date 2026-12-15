use anyhow::{Result, anyhow};
use spatial_id::RangeId;

const LAT_MAX: f64 = 85.0511;

/// 経度・緯度の多角形1つ。先頭が外周で、残りは穴。各リングは `[経度, 緯度]` の並び。
pub type Rings = Vec<Vec<[f64; 2]>>;

/// 多角形が少しでも触れる水平のマスを、行ごとに `[f_min, f_max]` の高さを付けた `RangeId` にする。
///
/// 辺はタイル座標（Web メルカトル）上の直線として扱う。穴の中のマスは含めない。
pub fn cover_rows(rings: &Rings, z: u8, f: [i32; 2]) -> Result<Vec<RangeId>> {
    let n = (1u64 << z) as f64;
    let max_index = (1u64 << z) - 1;
    let edges = tile_edges(rings, z);
    if edges.is_empty() {
        return Ok(Vec::new());
    }

    let y_min = edges.iter().map(|e| e.y_lo()).fold(f64::INFINITY, f64::min);
    let y_max = edges
        .iter()
        .map(|e| e.y_hi())
        .fold(f64::NEG_INFINITY, f64::max);
    let row_first = y_min.floor().clamp(0.0, n - 1.0) as u64;
    let row_last = (y_max.ceil() - 1.0).clamp(row_first as f64, n - 1.0) as u64;

    // 行 r の帯 [r, r+1] と重なる辺を、行ごとにまとめる
    let row_count = (row_last - row_first + 1) as usize;
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); row_count];
    for (i, e) in edges.iter().enumerate() {
        let first = e.y_lo().floor().max(row_first as f64) as u64;
        let last = e.y_hi().floor().min(row_last as f64) as u64;
        // 帯の下端ちょうどで終わる辺は、上の行の帯にも触れる
        let first = if e.y_lo().fract() == 0.0 && first > row_first {
            first - 1
        } else {
            first
        };
        for r in first..=last {
            buckets[(r - row_first) as usize].push(i);
        }
    }

    let mut ids = Vec::new();
    let mut spans: Vec<[f64; 2]> = Vec::new();
    for (offset, bucket) in buckets.iter().enumerate() {
        let row = row_first + offset as u64;
        let (top, bottom) = (row as f64, row as f64 + 1.0);
        spans.clear();
        for &i in bucket {
            if let Some(span) = edges[i].x_span_within(top, bottom) {
                spans.push(span);
            }
        }
        for line in [top, bottom] {
            scanline_spans(&edges, bucket, line, &mut spans);
        }
        for [a, b] in merge_spans(&mut spans) {
            let x0 = a.floor().clamp(0.0, max_index as f64) as u32;
            let x1 = ((b.ceil() - 1.0).max(a.floor())).clamp(0.0, max_index as f64) as u32;
            let id = RangeId::new(z, f, [x0, x1], row as u32)
                .map_err(|e| anyhow!("範囲IDを作れませんでした: {e}"))?;
            ids.push(id);
        }
    }
    Ok(ids)
}

#[derive(Debug, Clone, Copy)]
struct Edge {
    a: [f64; 2],
    b: [f64; 2],
}

impl Edge {
    fn y_lo(&self) -> f64 {
        self.a[1].min(self.b[1])
    }

    fn y_hi(&self) -> f64 {
        self.a[1].max(self.b[1])
    }

    fn x_at(&self, y: f64) -> f64 {
        let t = (y - self.a[1]) / (self.b[1] - self.a[1]);
        self.a[0] + t * (self.b[0] - self.a[0])
    }

    /// 帯 `[top, bottom]` に入る部分の x の範囲。
    fn x_span_within(&self, top: f64, bottom: f64) -> Option<[f64; 2]> {
        if self.y_hi() < top || self.y_lo() > bottom {
            return None;
        }
        if self.a[1] == self.b[1] {
            return Some([self.a[0].min(self.b[0]), self.a[0].max(self.b[0])]);
        }
        let y0 = self.y_lo().max(top);
        let y1 = self.y_hi().min(bottom);
        let (x0, x1) = (self.x_at(y0), self.x_at(y1));
        Some([x0.min(x1), x0.max(x1)])
    }
}

/// 経度・緯度のリングを、ズーム `z` の連続したタイル座標の辺にする。
fn tile_edges(rings: &Rings, z: u8) -> Vec<Edge> {
    let n = (1u64 << z) as f64;
    let to_tile = |&[lon, lat]: &[f64; 2]| -> [f64; 2] {
        let lat = lat.clamp(-LAT_MAX, LAT_MAX).to_radians();
        let x = (lon + 180.0) / 360.0 * n;
        let y = (1.0 - (lat.tan() + 1.0 / lat.cos()).ln() / std::f64::consts::PI) / 2.0 * n;
        [x, y]
    };
    let mut edges = Vec::new();
    for ring in rings {
        let pts: Vec<[f64; 2]> = ring.iter().map(to_tile).collect();
        if pts.len() < 2 {
            continue;
        }
        for i in 0..pts.len() {
            let (a, b) = (pts[i], pts[(i + 1) % pts.len()]);
            if a != b {
                edges.push(Edge { a, b });
            }
        }
    }
    edges
}

/// 水平線 `y = line` が多角形の内側を通る x の区間を、偶奇規則で求めて `out` に足す。
fn scanline_spans(edges: &[Edge], bucket: &[usize], line: f64, out: &mut Vec<[f64; 2]>) {
    let mut xs: Vec<f64> = bucket
        .iter()
        .map(|&i| edges[i])
        .filter(|e| e.a[1] != e.b[1] && e.y_lo() <= line && line < e.y_hi())
        .map(|e| e.x_at(line))
        .collect();
    xs.sort_by(f64::total_cmp);
    for pair in xs.chunks_exact(2) {
        out.push([pair[0], pair[1]]);
    }
}

/// 重なる・接する区間をまとめる。
fn merge_spans(spans: &mut [[f64; 2]]) -> Vec<[f64; 2]> {
    spans.sort_by(|p, q| p[0].total_cmp(&q[0]));
    let mut merged: Vec<[f64; 2]> = Vec::new();
    for &[a, b] in spans.iter() {
        match merged.last_mut() {
            Some(last) if a <= last[1] => last[1] = last[1].max(b),
            _ => merged.push([a, b]),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    use spatial_id::geometry::CoverSingleIds;

    fn our_cells(rings: &Rings, z: u8) -> HashSet<(u32, u32)> {
        let mut cells = HashSet::new();
        for id in cover_rows(rings, z, [0, 0]).unwrap() {
            let [x0, x1] = id.x();
            let [y0, y1] = id.y();
            for x in x0..=x1 {
                for y in y0..=y1 {
                    cells.insert((x, y));
                }
            }
        }
        cells
    }

    fn library_cells(rings: &Rings, z: u8) -> HashSet<(u32, u32)> {
        let coords: Vec<Vec<Vec<f64>>> = rings
            .iter()
            .map(|r| r.iter().map(|p| vec![p[0], p[1]]).collect())
            .collect();
        let json = serde_json::json!({ "type": "Polygon", "coordinates": coords }).to_string();
        let geojson: geojson::GeoJson = json.parse().unwrap();
        geojson
            .cover_single_ids(z)
            .unwrap()
            .map(|id| (id.x(), id.y()))
            .collect()
    }

    fn closed(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
        let mut ring = points.to_vec();
        ring.push(points[0]);
        ring
    }

    /// 凹んだ多角形でも spatial-id 自身の変換と同じマスになる
    #[test]
    fn concave_polygon_matches_library() {
        let rings = vec![closed(&[
            [139.700, 35.600],
            [139.760, 35.600],
            [139.760, 35.660],
            [139.740, 35.660],
            [139.735, 35.615],
            [139.722, 35.615],
            [139.718, 35.660],
            [139.700, 35.660],
        ])];
        assert_eq!(our_cells(&rings, 17), library_cells(&rings, 17));
    }

    /// 穴の中のマスを含めず、spatial-id 自身の変換と同じマスになる
    #[test]
    fn holed_polygon_matches_library() {
        let rings = vec![
            closed(&[
                [135.20, 34.40],
                [135.30, 34.40],
                [135.30, 34.48],
                [135.20, 34.48],
            ]),
            closed(&[[135.23, 34.42], [135.27, 34.42], [135.25, 34.46]]),
        ];
        assert_eq!(our_cells(&rings, 16), library_cells(&rings, 16));
    }

    /// マスの中心を通らない細長い多角形も、触れるマスをすべて覆う
    #[test]
    fn thin_polygon_is_covered() {
        let rings = vec![closed(&[
            [139.70, 35.6800],
            [139.75, 35.6800],
            [139.75, 35.68001],
        ])];
        let cells = our_cells(&rings, 14);
        let row = cells.iter().next().unwrap().1;
        let xs: Vec<u32> = (14549..=14552).collect();
        assert_eq!(cells, xs.into_iter().map(|x| (x, row)).collect());
        assert!(library_cells(&rings, 14).is_subset(&cells));
    }
}
