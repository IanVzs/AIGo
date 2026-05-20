// Copyright (c) 2026 IanVzs. All rights reserved.

//! AI 调用指标采集：内存聚合 + JSONL 后台落盘。
//!
//! 设计参考 langchain 项目的 metrics 模块：
//! - 单条调用通过 `record()` 写入；
//! - 写队列 + 后台线程异步持久化，避免阻塞 LLM 热路径；
//! - 进程启动时从 JSONL 重建聚合视图；
//! - 支持按 profile_id 维度汇总（calls/ok/fail/tokens/duration/last_*）。

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Mutex, RwLock};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

use crate::commands::config::get_data_dir;

const MAX_RECENT_RECORDS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub ts: String,
    pub profile_id: String,
    pub role: String,
    pub method: String,
    pub input_chars: u64,
    pub output_chars: u64,
    pub duration_ms: u64,
    pub ok: bool,
    #[serde(default)]
    pub input_tokens: Option<u32>,
    #[serde(default)]
    pub output_tokens: Option<u32>,
    #[serde(default)]
    pub total_tokens: Option<u32>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProfileStats {
    pub calls: u64,
    pub ok_calls: u64,
    pub fail_calls: u64,
    pub input_chars: u64,
    pub output_chars: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_duration_ms: u64,
    pub last_used_at: Option<String>,
    pub last_error: Option<String>,
}

impl ProfileStats {
    pub fn avg_duration_ms(&self) -> u64 {
        if self.calls == 0 {
            0
        } else {
            self.total_duration_ms / self.calls
        }
    }
}

struct MetricsState {
    agg: HashMap<String, ProfileStats>,
    recent: VecDeque<Record>,
}

impl MetricsState {
    fn new() -> Self {
        Self {
            agg: HashMap::new(),
            recent: VecDeque::with_capacity(MAX_RECENT_RECORDS),
        }
    }

    fn apply(&mut self, r: &Record) {
        let s = self.agg.entry(r.profile_id.clone()).or_default();
        s.calls += 1;
        if r.ok {
            s.ok_calls += 1;
        } else {
            s.fail_calls += 1;
            s.last_error = r.error.clone();
        }
        s.input_chars += r.input_chars;
        s.output_chars += r.output_chars;
        if let Some(t) = r.input_tokens {
            s.input_tokens += t as u64;
        }
        if let Some(t) = r.output_tokens {
            s.output_tokens += t as u64;
        }
        s.total_duration_ms += r.duration_ms;
        s.last_used_at = Some(r.ts.clone());

        if self.recent.len() >= MAX_RECENT_RECORDS {
            self.recent.pop_back();
        }
        self.recent.push_front(r.clone());
    }
}

static METRICS: Lazy<RwLock<MetricsState>> = Lazy::new(|| RwLock::new(MetricsState::new()));
static WRITER: Lazy<Mutex<Option<mpsc::Sender<WriterMsg>>>> = Lazy::new(|| Mutex::new(None));

// 即使某次调用 panic 污染了锁，下一次也可以正常恢复并继续工作。
fn read_state() -> std::sync::RwLockReadGuard<'static, MetricsState> {
    METRICS.read().unwrap_or_else(|p| p.into_inner())
}
fn write_state() -> std::sync::RwLockWriteGuard<'static, MetricsState> {
    METRICS.write().unwrap_or_else(|p| p.into_inner())
}
fn lock_writer() -> std::sync::MutexGuard<'static, Option<mpsc::Sender<WriterMsg>>> {
    WRITER.lock().unwrap_or_else(|p| p.into_inner())
}

enum WriterMsg {
    Append(Record),
    Reset,
    Rebind(PathBuf),
}

fn metrics_path() -> PathBuf {
    get_data_dir().join("llm_metrics.jsonl")
}

fn unix_ts_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn iso_now() -> String {
    // 简易 UTC 时间戳：YYYY-MM-DDTHH:MM:SSZ（不依赖 chrono）
    let secs = unix_ts_secs();
    let days = secs / 86400;
    let h = (secs % 86400) / 3600;
    let m = (secs % 3600) / 60;
    let s = secs % 60;

    // 把 1970-01-01 起的天数换算成 Y-M-D（Howard Hinnant 算法）
    let z = days as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, month, d, h, m, s
    )
}

fn writer_loop(rx: mpsc::Receiver<WriterMsg>, mut path: PathBuf) {
    while let Ok(msg) = rx.recv() {
        match msg {
            WriterMsg::Append(r) => {
                if let Some(parent) = path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Ok(line) = serde_json::to_string(&r) {
                    use std::io::Write;
                    if let Ok(mut f) =
                        fs::OpenOptions::new().append(true).create(true).open(&path)
                    {
                        let _ = writeln!(f, "{}", line);
                    }
                }
            }
            WriterMsg::Reset => {
                let _ = fs::remove_file(&path);
            }
            WriterMsg::Rebind(new_path) => {
                path = new_path;
            }
        }
    }
}

fn load_from_disk(path: &PathBuf) {
    if !path.exists() {
        return;
    }
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    let mut state = write_state();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(r) = serde_json::from_str::<Record>(line) {
            state.apply(&r);
        }
    }
}

pub fn init() {
    let path = metrics_path();
    load_from_disk(&path);

    let (tx, rx) = mpsc::channel::<WriterMsg>();
    thread::Builder::new()
        .name("llm-metrics-writer".into())
        .spawn(move || writer_loop(rx, path))
        .ok();
    *lock_writer() = Some(tx);
}

/// 数据目录切换后：清空内存聚合 + 从新目录加载 + 让后台 writer 落盘到新路径。
pub fn rebind_to_current_dir() {
    {
        let mut state = write_state();
        state.agg.clear();
        state.recent.clear();
    }
    let new_path = metrics_path();
    load_from_disk(&new_path);
    if let Some(tx) = lock_writer().as_ref() {
        let _ = tx.send(WriterMsg::Rebind(new_path));
    }
}

pub fn record(r: Record) {
    {
        let mut state = write_state();
        state.apply(&r);
    }
    if let Some(tx) = lock_writer().as_ref() {
        let _ = tx.send(WriterMsg::Append(r));
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsItem {
    pub id: String,
    pub stats: ProfileStats,
    pub avg_duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Totals {
    pub calls: u64,
    pub ok_calls: u64,
    pub fail_calls: u64,
    pub input_chars: u64,
    pub output_chars: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MetricsSnapshot {
    pub items: Vec<StatsItem>,
    pub totals: Totals,
}

pub fn snapshot() -> MetricsSnapshot {
    let state = read_state();
    let mut totals = Totals::default();
    let mut items = Vec::with_capacity(state.agg.len());
    for (id, s) in state.agg.iter() {
        totals.calls += s.calls;
        totals.ok_calls += s.ok_calls;
        totals.fail_calls += s.fail_calls;
        totals.input_chars += s.input_chars;
        totals.output_chars += s.output_chars;
        totals.input_tokens += s.input_tokens;
        totals.output_tokens += s.output_tokens;
        totals.total_duration_ms += s.total_duration_ms;

        items.push(StatsItem {
            id: id.clone(),
            stats: s.clone(),
            avg_duration_ms: s.avg_duration_ms(),
        });
    }
    items.sort_by(|a, b| a.id.cmp(&b.id));
    MetricsSnapshot { items, totals }
}

pub fn recent(limit: usize) -> Vec<Record> {
    let limit = limit.clamp(1, MAX_RECENT_RECORDS);
    let state = read_state();
    state.recent.iter().take(limit).cloned().collect()
}

pub fn reset() {
    {
        let mut state = write_state();
        state.agg.clear();
        state.recent.clear();
    }
    if let Some(tx) = lock_writer().as_ref() {
        let _ = tx.send(WriterMsg::Reset);
    }
}
