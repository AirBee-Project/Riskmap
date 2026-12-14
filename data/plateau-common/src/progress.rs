use std::time::{Duration, Instant};

use chrono::{DateTime, Local, TimeDelta};

pub struct ProgressTracker {
    total: usize,
    completed: usize,
    unit: &'static str,
    started_at: Instant,
}

impl ProgressTracker {
    pub fn new(total_cities: usize) -> Self {
        Self::with_unit(total_cities, "cities")
    }

    pub fn with_unit(total: usize, unit: &'static str) -> Self {
        Self {
            total,
            completed: 0,
            unit,
            started_at: Instant::now(),
        }
    }

    pub fn timestamp() -> String {
        Local::now().format("%Y-%m-%d %H:%M:%S %:z").to_string()
    }

    pub fn elapsed_str(&self) -> String {
        Self::format_duration(self.started_at.elapsed())
    }

    pub fn format_step_duration(d: Duration) -> String {
        if d.as_secs() < 10 {
            format!("{:.1}s", d.as_secs_f64())
        } else {
            Self::format_duration(d)
        }
    }

    pub fn on_city_completed(&mut self) -> String {
        self.advance(1)
    }

    pub fn advance(&mut self, count: usize) -> String {
        self.completed = self.completed.saturating_add(count);
        Self::format_line(
            Local::now(),
            self.completed,
            self.total,
            self.unit,
            self.started_at.elapsed(),
        )
    }

    fn format_line(
        now: DateTime<Local>,
        completed: usize,
        total: usize,
        unit: &str,
        elapsed: Duration,
    ) -> String {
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
        let eta_at = now + TimeDelta::seconds(eta.as_secs() as i64);
        format!(
            "[{}] progress {completed}/{total} {unit} ({pct:.1}%) | elapsed {} | eta {} (finish {})",
            now.format("%Y-%m-%d %H:%M:%S %:z"),
            Self::format_duration(elapsed),
            Self::format_duration(eta),
            eta_at.format("%H:%M:%S %:z"),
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

    /// 進捗行に現在時刻・経過時間・残り推定・完了予定時刻が含まれる
    #[test]
    fn formats_progress_with_timestamps_and_eta() {
        let now = Local::now();
        let line = ProgressTracker::format_line(now, 10, 100, "cities", Duration::from_secs(600));
        let expected_eta = (now + TimeDelta::seconds(5400))
            .format("%H:%M:%S %:z")
            .to_string();
        assert!(line.contains("progress 10/100 cities (10.0%)"));
        assert!(line.contains("elapsed 10m00s"));
        assert!(line.contains("eta 1h30m"));
        assert!(line.contains(&format!("finish {expected_eta}")));

        let done = ProgressTracker::format_line(now, 100, 100, "cities", Duration::from_secs(45));
        assert!(done.contains("progress 100/100 cities (100.0%) | elapsed 45s | eta 0s"));
    }
}
