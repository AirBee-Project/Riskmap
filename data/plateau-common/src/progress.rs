use std::time::{Duration, Instant};

pub struct ProgressTracker {
    total_cities: usize,
    completed_cities: usize,
    started_at: Instant,
}

impl ProgressTracker {
    pub fn new(total_cities: usize) -> Self {
        Self {
            total_cities,
            completed_cities: 0,
            started_at: Instant::now(),
        }
    }

    pub fn on_city_completed(&mut self) -> String {
        self.completed_cities += 1;
        Self::format_line(
            self.completed_cities,
            self.total_cities,
            self.started_at.elapsed(),
        )
    }

    fn format_line(completed: usize, total: usize, elapsed: Duration) -> String {
        let pct = if total == 0 {
            100.0
        } else {
            (completed as f64 / total as f64) * 100.0
        };
        let remaining = total.saturating_sub(completed);
        let eta = if completed == 0 || remaining == 0 {
            Duration::ZERO
        } else {
            elapsed.mul_f64(remaining as f64 / completed as f64)
        };
        format!(
            "  => 進捗 {completed}/{total} 自治体 ({pct:.1}%) | 経過 {} | 残り推定 {}",
            Self::format_duration(elapsed),
            Self::format_duration(eta),
        )
    }

    fn format_duration(d: Duration) -> String {
        let secs = d.as_secs();
        let hours = secs / 3600;
        let mins = (secs % 3600) / 60;
        let rem_secs = secs % 60;
        if hours > 0 {
            format!("{hours}h{mins:02}m")
        } else if mins > 0 {
            format!("{mins}m{rem_secs:02}s")
        } else {
            format!("{rem_secs}s")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 進捗率と経過時間および残り推定時間が正しく整形される
    #[test]
    fn formats_progress_and_eta() {
        let line = ProgressTracker::format_line(10, 100, Duration::from_secs(600));
        assert_eq!(
            line,
            "  => 進捗 10/100 自治体 (10.0%) | 経過 10m00s | 残り推定 1h30m"
        );

        let done = ProgressTracker::format_line(100, 100, Duration::from_secs(45));
        assert_eq!(
            done,
            "  => 進捗 100/100 自治体 (100.0%) | 経過 45s | 残り推定 0s"
        );
    }
}
