//! 変換プログラム共通のログ。
//!
//! 1行に1つの出来事を `時刻 プログラム名 種類 key=value ...` の形で標準出力に書く。
//! 種類は `start` / `phase` / `phase_done` / `progress` / `item` / `warn` / `done` / `error`。
//! `progress` 行は工程ごとの作業量（バイト数や件数）から、直近の速さで残り時間と完了予定時刻を出す。

use std::collections::VecDeque;
use std::fmt::{Display, Write as _};
use std::fs;
use std::io::Write as _;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, SecondsFormat, TimeDelta};

struct State {
    tool: &'static str,
    started: Instant,
    phases: Vec<&'static str>,
    current: Option<(usize, Instant)>,
    took: Vec<(&'static str, Duration)>,
    context: Vec<(&'static str, String)>,
    compact_bytes: u64,
    compact_time: Duration,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn state() -> MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 1行分のログ。`kv` で項目を足し、`emit` で書き出す。
#[must_use = "emit() を呼ぶまで書き出されません"]
pub struct Line {
    buf: String,
    mem: bool,
}

impl Line {
    fn new(event: &str) -> Self {
        let mut buf = timestamp(Local::now());
        let guard = state();
        if let Some(s) = guard.as_ref() {
            buf.push(' ');
            buf.push_str(s.tool);
            buf.push(' ');
            buf.push_str(event);
            if let Some((idx, _)) = s.current {
                let _ = write!(
                    buf,
                    " phase={}/{}:{}",
                    idx + 1,
                    s.phases.len(),
                    s.phases[idx]
                );
            }
        } else {
            buf.push_str(" - ");
            buf.push_str(event);
        }
        Self { buf, mem: false }
    }

    pub fn kv(mut self, key: &str, value: impl Display) -> Self {
        self.buf.push(' ');
        self.buf.push_str(key);
        self.buf.push('=');
        push_value(&mut self.buf, &value.to_string());
        self
    }

    pub fn kv_opt<T: Display>(self, key: &str, value: Option<T>) -> Self {
        match value {
            Some(v) => self.kv(key, v),
            None => self,
        }
    }

    /// バイト数を `12.3MiB` の形で足す
    pub fn bytes(self, key: &str, value: u64) -> Self {
        self.kv(key, fmt_bytes(value))
    }

    /// かかった時間を `took=` で足す
    pub fn took(self, value: Duration) -> Self {
        self.kv("took", fmt_duration(value))
    }

    /// 処理中の対象（`set_context` で設定したもの）を足す
    pub fn context(mut self) -> Self {
        let pairs = state()
            .as_ref()
            .map(|s| s.context.clone())
            .unwrap_or_default();
        for (k, v) in pairs {
            self = self.kv(k, v);
        }
        self
    }

    /// メモリの使用量（RSS・最大 RSS・上限）を行の最後に足す。取れない環境では何も足さない
    pub fn mem(mut self) -> Self {
        self.mem = true;
        self
    }

    pub fn emit(mut self) {
        if self.mem {
            self.mem = false;
            let mem = Mem::read();
            self = self
                .kv_opt("rss", mem.rss.map(fmt_bytes))
                .kv_opt("peak", mem.peak.map(fmt_bytes))
                .kv_opt("limit", mem.limit.map(fmt_bytes));
        }
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{}", self.buf);
        let _ = out.flush();
    }
}

fn push_value(buf: &mut String, value: &str) {
    let needs_quote = value.is_empty()
        || value
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '=' || c.is_control());
    if !needs_quote {
        buf.push_str(value);
        return;
    }
    buf.push('"');
    for c in value.chars() {
        match c {
            '"' => buf.push_str("\\\""),
            '\\' => buf.push_str("\\\\"),
            '\n' => buf.push_str("\\n"),
            '\r' => buf.push_str("\\r"),
            '\t' => buf.push_str("\\t"),
            c if c.is_control() => {
                let _ = write!(buf, "\\u{{{:x}}}", c as u32);
            }
            c => buf.push(c),
        }
    }
    buf.push('"');
}

fn timestamp(t: DateTime<Local>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, false)
}

/// 実行を始める。`phases` はこの実行で通る工程の名前を順に並べたもの。
/// 返り値の行に引数などを足して `emit` する。panic したときに `error` 行を書くフックもここで入れる。
pub fn start(tool: &'static str, phases: &[&'static str]) -> Line {
    *state() = Some(State {
        tool,
        started: Instant::now(),
        phases: phases.to_vec(),
        current: None,
        took: Vec::new(),
        context: Vec::new(),
        compact_bytes: 0,
        compact_time: Duration::ZERO,
    });
    install_panic_hook();
    Line::new("start").kv("phases", phases.join(",")).mem()
}

fn install_panic_hook() {
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let message = info
                .payload()
                .downcast_ref::<&str>()
                .map(|s| (*s).to_owned())
                .or_else(|| info.payload().downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "(不明)".to_owned());
            let thread = std::thread::current();
            Line::new("error")
                .kv("elapsed", fmt_duration(elapsed()))
                .context()
                .kv("thread", thread.name().unwrap_or("?"))
                .kv_opt("at", info.location())
                .kv("panic", message)
                .mem()
                .emit();
            previous(info);
        }));
    });
}

fn elapsed() -> Duration {
    state()
        .as_ref()
        .map_or(Duration::ZERO, |s| s.started.elapsed())
}

fn end_current_phase() {
    let ended = {
        let mut guard = state();
        let Some(s) = guard.as_mut() else { return };
        let Some((idx, started)) = s.current else {
            return;
        };
        let took = started.elapsed();
        s.took.push((s.phases[idx], took));
        took
    };
    // phase= は終わる工程のまま書く
    Line::new("phase_done").took(ended).mem().emit();
    if let Some(s) = state().as_mut() {
        s.current = None;
        s.context.clear();
    }
}

/// 次の工程に進む。前の工程の `phase_done` 行を書いてから、新しい工程の `phase` 行を返す。
pub fn phase(name: &'static str) -> Line {
    end_current_phase();
    if let Some(s) = state().as_mut() {
        let idx = match s.phases.iter().position(|p| *p == name) {
            Some(idx) => idx,
            None => {
                s.phases.push(name);
                s.phases.len() - 1
            }
        };
        s.current = Some((idx, Instant::now()));
    }
    Line::new("phase")
}

/// 処理中の対象を覚えておく。`error` 行と `Line::context` に出る。
pub fn set_context(key: &'static str, value: impl Display) {
    if let Some(s) = state().as_mut() {
        let value = value.to_string();
        match s.context.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = value,
            None => s.context.push((key, value)),
        }
    }
}

pub fn clear_context(key: &'static str) {
    if let Some(s) = state().as_mut() {
        s.context.retain(|(k, _)| *k != key);
    }
}

/// 1件ごとの詳細の行。`what` は何の行か（`gml`・`tile`・`upload` など）。
pub fn item(what: &str) -> Line {
    Line::new("item").kv("what", what)
}

/// 処理は続けるが目を通してほしいことの行
pub fn warn(what: &str) -> Line {
    Line::new("warn").kv("what", what)
}

/// 実行が終わったときの行。今の工程を閉じ、全体の経過時間と工程ごとの時間を足す。
pub fn done() -> Line {
    end_current_phase();
    let (elapsed, took) = state()
        .as_ref()
        .map_or((Duration::ZERO, String::new()), |s| {
            let took = s
                .took
                .iter()
                .map(|(name, d)| format!("{name}:{}", fmt_duration(*d)))
                .collect::<Vec<_>>()
                .join(",");
            (s.started.elapsed(), took)
        });
    Line::new("done")
        .kv("elapsed", fmt_duration(elapsed))
        .kv("phases", took)
        .mem()
}

/// 失敗したら `error` 行を書いてから、そのまま返す。`main` の最後で使う。
pub fn report<T>(result: anyhow::Result<T>) -> anyhow::Result<T> {
    if let Err(err) = &result {
        Line::new("error")
            .kv("elapsed", fmt_duration(elapsed()))
            .context()
            .kv("error", format!("{err:#}"))
            .mem()
            .emit();
    }
    result
}

/// compact が終わったことを書き、最後の compact にかかる時間の見積もりに使う速さを覚える。
pub fn compacted(file: &str, before: u64, after: u64, took: Duration) {
    if let Some(s) = state().as_mut() {
        s.compact_bytes = s.compact_bytes.saturating_add(before);
        s.compact_time += took;
    }
    item("compact")
        .kv("file", file)
        .bytes("before", before)
        .bytes("after", after)
        .took(took)
        .mem()
        .emit();
}

/// これまでの compact の速さから、`bytes` 分の compact にかかる時間を見積もる。
/// まだ compact していなければ `None`。
pub fn compact_estimate(bytes: u64) -> Option<Duration> {
    let guard = state();
    let s = guard.as_ref()?;
    if s.compact_bytes == 0 || s.compact_time.is_zero() {
        return None;
    }
    let rate = s.compact_bytes as f64 / s.compact_time.as_secs_f64();
    Some(Duration::from_secs_f64(bytes as f64 / rate))
}

/// 作業量の単位
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unit {
    Bytes,
    Count(&'static str),
}

/// 1つの工程の進み具合。作業量が進むたびに `advance` を呼び、返ってきた行を書く。
pub struct Progress {
    unit: Unit,
    total: u64,
    done: u64,
    started: Instant,
    last_emit: Instant,
    interval: Duration,
    window: VecDeque<(Instant, u64)>,
    tail: Duration,
    unknown: Vec<&'static str>,
    completed_emitted: bool,
}

impl Progress {
    /// 残り時間に使う速さを測る幅
    const WINDOW: Duration = Duration::from_secs(600);
    const DEFAULT_INTERVAL: Duration = Duration::from_secs(30);

    pub fn new(unit: Unit, total: u64) -> Self {
        let now = Instant::now();
        let interval = std::env::var("RUNLOG_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map_or(Self::DEFAULT_INTERVAL, Duration::from_secs);
        Self {
            unit,
            total,
            done: 0,
            started: now,
            last_emit: now,
            interval,
            window: VecDeque::from([(now, 0)]),
            tail: Duration::ZERO,
            unknown: Vec::new(),
            completed_emitted: false,
        }
    }

    pub fn done(&self) -> u64 {
        self.done
    }

    pub fn total(&self) -> u64 {
        self.total
    }

    /// この工程のあとの工程にかかる時間の見積もり。見積もれない工程は `unknown` に名前を入れる。
    pub fn set_tail(&mut self, estimate: Duration, unknown: &[&'static str]) {
        self.tail = estimate;
        self.unknown = unknown.to_vec();
    }

    /// 作業量を `amount` 進める。前の行から一定時間たったか、工程が終わったときだけ行を返す。
    pub fn advance(&mut self, amount: u64) -> Option<Line> {
        let now = Instant::now();
        self.done = self.done.saturating_add(amount);
        self.window.push_back((now, self.done));
        while self.window.len() > 2 && now.duration_since(self.window[1].0) >= Self::WINDOW {
            self.window.pop_front();
        }
        let completed = self.done >= self.total;
        let due = now.duration_since(self.last_emit) >= self.interval;
        if (completed && !self.completed_emitted) || (due && !completed) {
            self.completed_emitted |= completed;
            self.last_emit = now;
            Some(self.line())
        } else {
            None
        }
    }

    /// この工程の残り時間。速さがまだ測れなければ `None`。
    pub fn eta(&self) -> Option<Duration> {
        if self.done >= self.total {
            return Some(Duration::ZERO);
        }
        let (t0, d0) = *self.window.front()?;
        let (t1, d1) = *self.window.back()?;
        let span = t1.duration_since(t0).as_secs_f64();
        if d1 <= d0 || span <= 0.0 {
            return None;
        }
        let rate = (d1 - d0) as f64 / span;
        Some(Duration::from_secs_f64(
            (self.total - self.done) as f64 / rate,
        ))
    }

    /// 今の進み具合の `progress` 行
    pub fn line(&self) -> Line {
        let pct = if self.total == 0 {
            100.0
        } else {
            (self.done as f64 / self.total as f64 * 100.0).min(100.0)
        };
        let done = match self.unit {
            Unit::Bytes => format!("{}/{}", fmt_bytes(self.done), fmt_bytes(self.total)),
            Unit::Count(_) => format!("{}/{}", self.done, self.total),
        };
        let mut line = Line::new("progress").kv("done", done);
        if let Unit::Count(unit) = self.unit {
            line = line.kv("unit", unit);
        }
        line = line
            .kv("pct", format!("{pct:.1}"))
            .kv("elapsed", fmt_duration(self.started.elapsed()))
            .kv("run", fmt_duration(elapsed()));
        match self.eta() {
            Some(eta) => {
                let total = eta + self.tail;
                let finish = Local::now() + TimeDelta::from_std(total).unwrap_or(TimeDelta::zero());
                line = line
                    .kv("eta", fmt_duration(eta))
                    .kv("eta_total", fmt_duration(total))
                    .kv("finish", timestamp(finish));
            }
            None => line = line.kv("eta", "?"),
        }
        if !self.unknown.is_empty() {
            line = line.kv("eta_excludes", self.unknown.join(","));
        }
        line.mem()
    }
}

/// メモリの使用量。Linux 以外では取れない。
#[derive(Debug, Default, Clone, Copy)]
pub struct Mem {
    pub rss: Option<u64>,
    pub peak: Option<u64>,
    pub limit: Option<u64>,
}

impl Mem {
    pub fn read() -> Self {
        let status = fs::read_to_string("/proc/self/status").unwrap_or_default();
        Self {
            rss: status_kib(&status, "VmRSS:"),
            peak: status_kib(&status, "VmHWM:"),
            limit: memory_limit(),
        }
    }
}

fn status_kib(status: &str, key: &str) -> Option<u64> {
    let line = status.lines().find(|l| l.starts_with(key))?;
    let kib: u64 = line[key.len()..].split_whitespace().next()?.parse().ok()?;
    Some(kib * 1024)
}

/// コンテナのメモリ上限（cgroup v2、なければ v1）。上限なしなら `None`
fn memory_limit() -> Option<u64> {
    static LIMIT: OnceLock<Option<u64>> = OnceLock::new();
    *LIMIT.get_or_init(|| {
        let v2 = fs::read_to_string("/sys/fs/cgroup/memory.max").ok();
        let v1 = || fs::read_to_string("/sys/fs/cgroup/memory/memory.limit_in_bytes").ok();
        let raw = v2.or_else(v1)?;
        let value: u64 = raw.trim().parse().ok()?;
        (value < 1 << 60).then_some(value)
    })
}

/// ログに出すファイル名（パスの最後の部分）
pub fn file_label(path: &std::path::Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// ディレクトリ直下のファイルの合計サイズ。出力先の大きさを見るのに使う
pub fn dir_bytes(dir: &std::path::Path) -> u64 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

pub fn fmt_bytes(n: u64) -> String {
    const UNITS: [&str; 5] = ["KiB", "MiB", "GiB", "TiB", "PiB"];
    if n < 1024 {
        return format!("{n}B");
    }
    let mut value = n as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1}{}", UNITS[unit])
}

pub fn fmt_duration(d: Duration) -> String {
    let secs = d.as_secs();
    if secs < 10 {
        return format!("{:.1}s", d.as_secs_f64());
    }
    let (days, hours, mins, rem) = (secs / 86400, secs / 3600 % 24, secs / 60 % 60, secs % 60);
    if days > 0 {
        format!("{days}d{hours:02}h")
    } else if hours > 0 {
        format!("{hours}h{mins:02}m")
    } else if mins > 0 {
        format!("{mins}m{rem:02}s")
    } else {
        format!("{rem}s")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_values_only_when_needed() {
        let mut buf = String::new();
        push_value(&mut buf, "13101_bldg.gml");
        assert_eq!(buf, "13101_bldg.gml");

        let mut buf = String::new();
        push_value(&mut buf, "千代田区 丸の内");
        assert_eq!(buf, "\"千代田区 丸の内\"");

        let mut buf = String::new();
        push_value(&mut buf, "a=\"b\"\nc");
        assert_eq!(buf, "\"a=\\\"b\\\"\\nc\"");

        let mut buf = String::new();
        push_value(&mut buf, "");
        assert_eq!(buf, "\"\"");
    }

    #[test]
    fn formats_bytes_and_durations() {
        assert_eq!(fmt_bytes(512), "512B");
        assert_eq!(fmt_bytes(1536), "1.5KiB");
        assert_eq!(fmt_bytes(18 * 1024 * 1024 * 1024), "18.0GiB");
        assert_eq!(fmt_duration(Duration::from_millis(4200)), "4.2s");
        assert_eq!(fmt_duration(Duration::from_secs(42)), "42s");
        assert_eq!(fmt_duration(Duration::from_secs(185)), "3m05s");
        assert_eq!(fmt_duration(Duration::from_secs(3720)), "1h02m");
        assert_eq!(fmt_duration(Duration::from_secs(97_200)), "1d03h");
    }

    #[test]
    fn eta_uses_recent_rate_and_reports_completion_once() {
        let mut p = Progress::new(Unit::Count("files"), 100);
        p.interval = Duration::from_secs(3600);
        let base = p.started;
        // 10 秒で 10 件 → 残り 90 件は 90 秒
        p.window = VecDeque::from([(base, 0), (base + Duration::from_secs(10), 10)]);
        p.done = 10;
        let eta = p.eta().unwrap().as_secs_f64();
        assert!((eta - 90.0).abs() < 0.01, "{eta}");

        assert!(p.advance(1).is_none());
        assert!(p.advance(89).is_some());
        assert!(p.advance(0).is_none());
        assert_eq!(p.eta(), Some(Duration::ZERO));
    }

    #[test]
    fn progress_line_has_common_fields() {
        let mut p = Progress::new(Unit::Bytes, 4 * 1024 * 1024);
        p.set_tail(Duration::from_secs(60), &["upload"]);
        let base = p.started;
        p.window = VecDeque::from([(base, 0), (base + Duration::from_secs(10), 1024 * 1024)]);
        p.done = 1024 * 1024;
        let line = p.line().buf;
        assert!(line.contains(" progress "), "{line}");
        assert!(line.contains("done=1.0MiB/4.0MiB"), "{line}");
        assert!(line.contains("pct=25.0"), "{line}");
        assert!(line.contains("eta=30s"), "{line}");
        assert!(line.contains("eta_total=1m30s"), "{line}");
        assert!(line.contains("finish="), "{line}");
        assert!(line.contains("eta_excludes=upload"), "{line}");
    }
}
