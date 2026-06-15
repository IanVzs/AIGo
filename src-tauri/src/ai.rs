// Copyright (c) 2026 IanVzs. All rights reserved.

use once_cell::sync::Lazy;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::ai_metrics::{self, Record};
use crate::commands::config::get_data_dir;

macro_rules! ai_log {
    ($msg:expr) => {
        println!("[AI] {}", $msg);
    };
    ($fmt:expr, $($arg:tt)*) => {
        println!("[AI] {}", format!($fmt, $($arg)*));
    };
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LLMProfile {
    pub id: String,
    pub name: String,
    pub model: String,
    pub api_key: String,
    pub base_url: String,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_top_p")]
    pub top_p: f32,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
    #[serde(default)]
    pub note: String,
}

fn default_temperature() -> f32 {
    0.1
}
fn default_top_p() -> f32 {
    0.95
}
fn default_timeout() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LLMConfig {
    pub primary_id: Option<String>,
    #[serde(default)]
    pub backup_ids: Vec<String>,
    #[serde(default)]
    pub profiles: Vec<LLMProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<bool>,
}

/// 流式回调事件（与 Tauri 解耦，由 commands 层转成前端 Channel 事件）。
pub enum StreamUpdate {
    /// 即将尝试某个 profile（前端据此重置当前缓冲，便于失败回退）
    Start(String),
    /// 一段新增的正文文本
    Delta(String),
    /// 一段新增的推理 / 思考过程文本（部分模型如 deepseek-reasoner 会返回）
    Reasoning(String),
}

#[derive(Debug, Deserialize)]
struct StreamChunk {
    #[serde(default)]
    choices: Vec<StreamChoice>,
}

#[derive(Debug, Deserialize)]
struct StreamChoice {
    #[serde(default)]
    delta: StreamDelta,
}

#[derive(Debug, Default, Deserialize)]
struct StreamDelta {
    #[serde(default)]
    content: Option<String>,
    // 不同厂商的思考字段命名：DeepSeek 用 reasoning_content，部分用 reasoning
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    reasoning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatChoice {
    pub message: ChatMessage,
    pub finish_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatUsage {
    pub prompt_tokens: Option<u32>,
    pub completion_tokens: Option<u32>,
    pub total_tokens: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatResponse {
    pub choices: Vec<ChatChoice>,
    pub usage: Option<ChatUsage>,
}

#[derive(Debug)]
pub enum AIError {
    NoProfileConfigured,
    AllProfilesFailed(Vec<(String, String)>),
    HttpError(String),
    JsonError(String),
    ConfigError(String),
}

impl std::fmt::Display for AIError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AIError::NoProfileConfigured => write!(f, "未配置任何 LLM 模型"),
            AIError::AllProfilesFailed(errors) => {
                let detail = errors
                    .iter()
                    .map(|(pid, e)| format!("{}: {}", pid, e))
                    .collect::<Vec<_>>()
                    .join("; ");
                write!(f, "所有模型调用失败: {}", detail)
            }
            AIError::HttpError(e) => write!(f, "HTTP 请求失败: {}", e),
            AIError::JsonError(e) => write!(f, "JSON 解析失败: {}", e),
            AIError::ConfigError(e) => write!(f, "配置错误: {}", e),
        }
    }
}

struct HealthTracker {
    failures: HashMap<String, Vec<Instant>>,
    demoted_until: HashMap<String, Instant>,
    window: Duration,
    threshold: usize,
    cooldown: Duration,
}

#[derive(Debug, Clone, Serialize)]
pub struct HealthInfo {
    pub demoted: bool,
    pub demoted_remaining_sec: u64,
    pub recent_failures: usize,
    pub window_sec: u64,
    pub fail_threshold: usize,
    pub cooldown_sec: u64,
}

impl HealthTracker {
    fn new() -> Self {
        Self {
            failures: HashMap::new(),
            demoted_until: HashMap::new(),
            window: Duration::from_secs(60),
            threshold: 3,
            cooldown: Duration::from_secs(300),
        }
    }

    fn evict_old(&mut self, pid: &str, now: Instant) {
        if let Some(list) = self.failures.get_mut(pid) {
            list.retain(|&t| now.duration_since(t) < self.window);
        }
    }

    fn record_success(&mut self, pid: &str) {
        self.failures.remove(pid);
        self.demoted_until.remove(pid);
    }

    fn record_failure(&mut self, pid: &str) -> bool {
        let now = Instant::now();
        self.evict_old(pid, now);

        let list = self.failures.entry(pid.to_string()).or_default();
        list.push(now);

        if list.len() >= self.threshold && self.demoted_until.get(pid).is_none() {
            self.demoted_until
                .insert(pid.to_string(), now + self.cooldown);
            return true;
        }
        false
    }

    fn is_demoted(&self, pid: &str, now: Instant) -> bool {
        if let Some(&until) = self.demoted_until.get(pid) {
            if now < until {
                return true;
            }
        }
        false
    }

    fn info(&self, pid: &str, now: Instant) -> HealthInfo {
        let demoted_remaining = self
            .demoted_until
            .get(pid)
            .and_then(|&until| {
                if now < until {
                    Some(until.duration_since(now).as_secs())
                } else {
                    None
                }
            })
            .unwrap_or(0);

        let recent = self
            .failures
            .get(pid)
            .map(|list| {
                list.iter()
                    .filter(|&&t| now.duration_since(t) < self.window)
                    .count()
            })
            .unwrap_or(0);

        HealthInfo {
            demoted: demoted_remaining > 0,
            demoted_remaining_sec: demoted_remaining,
            recent_failures: recent,
            window_sec: self.window.as_secs(),
            fail_threshold: self.threshold,
            cooldown_sec: self.cooldown.as_secs(),
        }
    }
}

static LLM_CONFIG: Lazy<RwLock<LLMConfig>> = Lazy::new(|| RwLock::new(LLMConfig::default()));
static HEALTH: Lazy<Mutex<HealthTracker>> = Lazy::new(|| Mutex::new(HealthTracker::new()));

// 即使某次调用 panic 污染了锁，下一次也可以正常恢复并继续工作。
fn lock_health() -> std::sync::MutexGuard<'static, HealthTracker> {
    HEALTH.lock().unwrap_or_else(|p| p.into_inner())
}
fn read_config() -> std::sync::RwLockReadGuard<'static, LLMConfig> {
    LLM_CONFIG.read().unwrap_or_else(|p| p.into_inner())
}
fn write_config() -> std::sync::RwLockWriteGuard<'static, LLMConfig> {
    LLM_CONFIG.write().unwrap_or_else(|p| p.into_inner())
}
static HTTP_CLIENT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .user_agent("aigo-ai/1.0")
        .timeout(Duration::from_secs(120))
        .build()
        .expect("failed to build http client")
});

fn config_path() -> PathBuf {
    get_data_dir().join("llm_profiles.json")
}

pub fn load_config() -> Result<(), AIError> {
    let path = config_path();
    if !path.exists() {
        let mut cfg = write_config();
        *cfg = LLMConfig::default();
        return Ok(());
    }

    match fs::read_to_string(&path) {
        Ok(content) => match serde_json::from_str::<LLMConfig>(&content) {
            Ok(cfg) => {
                let mut guard = write_config();
                *guard = cfg;
                ai_log!("LLM 配置已加载: {} 个 profile", guard.profiles.len());
                Ok(())
            }
            Err(e) => Err(AIError::ConfigError(e.to_string())),
        },
        Err(e) => Err(AIError::ConfigError(e.to_string())),
    }
}

pub fn save_config(cfg: &LLMConfig) -> Result<(), AIError> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let json =
        serde_json::to_string_pretty(cfg).map_err(|e| AIError::ConfigError(e.to_string()))?;

    fs::write(&path, json).map_err(|e| AIError::ConfigError(e.to_string()))?;

    {
        let mut guard = write_config();
        *guard = cfg.clone();
    }
    ai_log!("LLM 配置已保存");
    Ok(())
}

pub fn get_config() -> LLMConfig {
    read_config().clone()
}

fn build_active_chain() -> Vec<LLMProfile> {
    let cfg = get_config();
    let now = Instant::now();
    let health = lock_health();

    let mut primary = None;
    let mut backups: Vec<LLMProfile> = Vec::new();
    let mut demoted: Vec<LLMProfile> = Vec::new();

    for p in &cfg.profiles {
        let is_demoted = health.is_demoted(&p.id, now);
        if Some(p.id.as_str()) == cfg.primary_id.as_deref() {
            if is_demoted {
                demoted.push(p.clone());
            } else {
                primary = Some(p.clone());
            }
        } else if cfg.backup_ids.contains(&p.id) {
            if is_demoted {
                demoted.push(p.clone());
            } else {
                backups.push(p.clone());
            }
        }
    }

    let mut chain = Vec::new();
    if let Some(p) = primary {
        chain.push(p);
    }
    chain.extend(backups);
    chain.extend(demoted);
    chain
}

fn log_chat_request(profile: &LLMProfile, messages: &[ChatMessage], stream: bool) {
    let messages_json = serde_json::to_string_pretty(messages)
        .unwrap_or_else(|e| format!("序列化 messages 失败: {}", e));
    ai_log!(
        "AI 请求 => stream={}, profile={}, model={}, base_url={}\nmessages:\n{}",
        stream,
        profile.id,
        profile.model,
        profile.base_url,
        messages_json
    );
}

fn log_chat_response(profile_id: &str, stream: bool, content: &str) {
    ai_log!(
        "AI 返回 <= stream={}, profile={}\ncontent:\n{}",
        stream,
        profile_id,
        content
    );
}

fn call_one(profile: &LLMProfile, messages: &[ChatMessage]) -> Result<ChatResponse, AIError> {
    let url = format!(
        "{}/chat/completions",
        profile.base_url.trim_end_matches('/')
    );

    let req = ChatRequest {
        model: profile.model.clone(),
        messages: messages.to_vec(),
        temperature: Some(profile.temperature),
        top_p: Some(profile.top_p),
        max_tokens: profile.max_tokens,
        stream: None,
    };

    log_chat_request(profile, messages, false);

    let resp = HTTP_CLIENT
        .post(&url)
        .bearer_auth(&profile.api_key)
        .json(&req)
        .timeout(Duration::from_secs(profile.timeout_secs))
        .send()
        .map_err(|e: reqwest::Error| AIError::HttpError(e.to_string()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        return Err(AIError::HttpError(format!("{} - {}", status, text)));
    }

    let chat: ChatResponse = resp
        .json()
        .map_err(|e: reqwest::Error| AIError::JsonError(e.to_string()))?;

    Ok(chat)
}

/// 流式调用单个 profile：逐行解析 SSE，累计文本并通过 on_delta 回调实时吐出。
/// 每读一行都检查 should_stop()，支持前端中断。返回完整（或被中断时的部分）文本。
fn call_one_stream<F, S>(
    profile: &LLMProfile,
    messages: &[ChatMessage],
    on_update: &mut F,
    should_stop: &S,
) -> Result<String, AIError>
where
    F: FnMut(StreamUpdate),
    S: Fn() -> bool,
{
    use std::io::BufRead;

    let url = format!(
        "{}/chat/completions",
        profile.base_url.trim_end_matches('/')
    );

    let req = ChatRequest {
        model: profile.model.clone(),
        messages: messages.to_vec(),
        temperature: Some(profile.temperature),
        top_p: Some(profile.top_p),
        max_tokens: profile.max_tokens,
        stream: Some(true),
    };

    log_chat_request(profile, messages, true);

    let resp = HTTP_CLIENT
        .post(&url)
        .bearer_auth(&profile.api_key)
        .json(&req)
        // 流式读取期间不套用较短的单请求超时，避免长回答被中途截断
        .timeout(Duration::from_secs(profile.timeout_secs.max(300)))
        .send()
        .map_err(|e: reqwest::Error| AIError::HttpError(e.to_string()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        return Err(AIError::HttpError(format!("{} - {}", status, text)));
    }

    let reader = std::io::BufReader::new(resp);
    let mut acc = String::new();

    for line in reader.lines() {
        if should_stop() {
            break;
        }
        let line = line.map_err(|e| AIError::HttpError(e.to_string()))?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let data = match line.strip_prefix("data:") {
            Some(rest) => rest.trim(),
            None => continue,
        };
        if data == "[DONE]" {
            break;
        }
        if let Ok(chunk) = serde_json::from_str::<StreamChunk>(data) {
            if let Some(choice) = chunk.choices.first() {
                let reasoning = choice
                    .delta
                    .reasoning_content
                    .as_deref()
                    .or(choice.delta.reasoning.as_deref());
                if let Some(r) = reasoning {
                    if !r.is_empty() {
                        on_update(StreamUpdate::Reasoning(r.to_string()));
                    }
                }
                if let Some(content) = &choice.delta.content {
                    if !content.is_empty() {
                        acc.push_str(content.as_str());
                        on_update(StreamUpdate::Delta(content.to_string()));
                    }
                }
            }
        }
    }

    Ok(acc)
}

fn input_chars(messages: &[ChatMessage]) -> u64 {
    messages
        .iter()
        .map(|m| m.content.chars().count() as u64)
        .sum()
}

fn role_of(pid: &str, cfg: &LLMConfig) -> String {
    if cfg.primary_id.as_deref() == Some(pid) {
        "primary".to_string()
    } else if let Some(idx) = cfg.backup_ids.iter().position(|x| x == pid) {
        format!("backup#{}", idx + 1)
    } else {
        "other".to_string()
    }
}

pub fn chat(messages: &[ChatMessage]) -> Result<(String, String), AIError> {
    load_config().ok();
    run_chain(messages, build_active_chain())
}

/// 用户在聊天页显式选择某个模型时：把该模型放到链首，其余作为自动回退保留。
/// preferred_id 为 None / "" / "auto" 时等价于普通的主备链调用。
pub fn chat_preferred(
    messages: &[ChatMessage],
    preferred_id: Option<&str>,
) -> Result<(String, String), AIError> {
    load_config().ok();
    let mut chain = build_active_chain();
    if let Some(pid) = preferred_id {
        if !pid.is_empty() && pid != "auto" {
            let cfg = get_config();
            if let Some(p) = cfg.profiles.iter().find(|p| p.id == pid) {
                chain.retain(|c| c.id != pid);
                chain.insert(0, p.clone());
            }
        }
    }
    run_chain(messages, chain)
}

fn run_chain(
    messages: &[ChatMessage],
    chain: Vec<LLMProfile>,
) -> Result<(String, String), AIError> {
    if chain.is_empty() {
        return Err(AIError::NoProfileConfigured);
    }

    let cfg = get_config();
    let in_chars = input_chars(messages);
    let mut errors: Vec<(String, String)> = Vec::new();
    let mut health = lock_health();

    for profile in chain {
        let pid = profile.id.clone();
        let role = role_of(&pid, &cfg);
        let started = Instant::now();
        match call_one(&profile, messages) {
            Ok(resp) => {
                if let Some(choice) = resp.choices.first() {
                    let content = choice.message.content.clone();
                    let duration = started.elapsed().as_millis() as u64;
                    health.record_success(&pid);
                    ai_log!("模型 {} 调用成功", pid);
                    log_chat_response(&pid, false, &content);

                    ai_metrics::record(Record {
                        ts: ai_metrics::iso_now(),
                        profile_id: pid.clone(),
                        role,
                        method: "invoke".to_string(),
                        input_chars: in_chars,
                        output_chars: content.chars().count() as u64,
                        duration_ms: duration,
                        ok: true,
                        input_tokens: resp.usage.as_ref().and_then(|u| u.prompt_tokens),
                        output_tokens: resp.usage.as_ref().and_then(|u| u.completion_tokens),
                        total_tokens: resp.usage.as_ref().and_then(|u| u.total_tokens),
                        error: None,
                    });

                    return Ok((content, pid));
                }
            }
            Err(e) => {
                let err_str = e.to_string();
                let duration = started.elapsed().as_millis() as u64;
                ai_log!("模型 {} 调用失败: {}", pid, err_str);
                let triggered = health.record_failure(&pid);
                if triggered {
                    ai_log!("模型 {} 因连续失败被临时降级", pid);
                }

                ai_metrics::record(Record {
                    ts: ai_metrics::iso_now(),
                    profile_id: pid.clone(),
                    role,
                    method: "invoke".to_string(),
                    input_chars: in_chars,
                    output_chars: 0,
                    duration_ms: duration,
                    ok: false,
                    input_tokens: None,
                    output_tokens: None,
                    total_tokens: None,
                    error: Some(err_str.clone()),
                });

                errors.push((pid, err_str));
            }
        }
    }

    Err(AIError::AllProfilesFailed(errors))
}

/// 流式版的多轮对话：与 chat_preferred 同样的主备链 + 健康度逻辑，但通过
/// on_update 回调实时吐字；should_stop 返回 true 时尽快停止（保留已生成内容）。
pub fn chat_stream<F, S>(
    messages: &[ChatMessage],
    preferred_id: Option<&str>,
    on_update: &mut F,
    should_stop: &S,
) -> Result<(String, String), AIError>
where
    F: FnMut(StreamUpdate),
    S: Fn() -> bool,
{
    load_config().ok();

    let mut chain = build_active_chain();
    if let Some(pid) = preferred_id {
        if !pid.is_empty() && pid != "auto" {
            let cfg = get_config();
            if let Some(p) = cfg.profiles.iter().find(|p| p.id == pid) {
                chain.retain(|c| c.id != pid);
                chain.insert(0, p.clone());
            }
        }
    }
    if chain.is_empty() {
        return Err(AIError::NoProfileConfigured);
    }

    let cfg = get_config();
    let in_chars = input_chars(messages);
    let mut errors: Vec<(String, String)> = Vec::new();
    let mut health = lock_health();

    for profile in chain {
        let pid = profile.id.clone();
        let role = role_of(&pid, &cfg);
        let started = Instant::now();

        // 通知前端：开始尝试这个 profile（用于失败回退时重置缓冲）
        on_update(StreamUpdate::Start(pid.clone()));

        match call_one_stream(&profile, messages, on_update, should_stop) {
            Ok(content) => {
                let duration = started.elapsed().as_millis() as u64;
                health.record_success(&pid);
                ai_log!("模型 {} 流式调用成功", pid);
                log_chat_response(&pid, true, &content);

                ai_metrics::record(Record {
                    ts: ai_metrics::iso_now(),
                    profile_id: pid.clone(),
                    role,
                    method: "stream".to_string(),
                    input_chars: in_chars,
                    output_chars: content.chars().count() as u64,
                    duration_ms: duration,
                    ok: true,
                    input_tokens: None,
                    output_tokens: None,
                    total_tokens: None,
                    error: None,
                });

                return Ok((content, pid));
            }
            Err(e) => {
                let err_str = e.to_string();
                let duration = started.elapsed().as_millis() as u64;
                ai_log!("模型 {} 流式调用失败: {}", pid, err_str);
                let triggered = health.record_failure(&pid);
                if triggered {
                    ai_log!("模型 {} 因连续失败被临时降级", pid);
                }

                ai_metrics::record(Record {
                    ts: ai_metrics::iso_now(),
                    profile_id: pid.clone(),
                    role,
                    method: "stream".to_string(),
                    input_chars: in_chars,
                    output_chars: 0,
                    duration_ms: duration,
                    ok: false,
                    input_tokens: None,
                    output_tokens: None,
                    total_tokens: None,
                    error: Some(err_str.clone()),
                });

                errors.push((pid, err_str));
            }
        }
    }

    Err(AIError::AllProfilesFailed(errors))
}

pub fn chat_with_system(
    user_prompt: &str,
    system_prompt: Option<&str>,
) -> Result<(String, String), AIError> {
    let mut messages = Vec::new();
    if let Some(sys) = system_prompt {
        messages.push(ChatMessage {
            role: "system".to_string(),
            content: sys.to_string(),
        });
    }
    messages.push(ChatMessage {
        role: "user".to_string(),
        content: user_prompt.to_string(),
    });
    chat(&messages)
}

pub fn generate_sql(
    nl: &str,
    db_type: &str,
    schema_hint: Option<&str>,
) -> Result<(String, String), AIError> {
    let system = format!(
        "你是一个专业的 {} 数据库 SQL 专家。只输出可直接执行的 SQL，不要解释，不要 markdown 代码块。",
        db_type
    );
    let mut user = format!("自然语言需求: {}\n\n", nl);
    if let Some(hint) = schema_hint {
        user.push_str("相关表结构参考:\n");
        user.push_str(hint);
        user.push_str("\n\n");
    }
    user.push_str("请生成对应的 SQL 语句：");

    chat_with_system(&user, Some(&system))
}

pub fn generate_redis_command(
    nl: &str,
    key_info: Option<&str>,
) -> Result<(String, String), AIError> {
    let system =
        "你是一个 Redis 专家。只输出可直接执行的 Redis 命令或 Lua 脚本，不要任何解释或 markdown。";
    let mut user = format!("需求: {}\n", nl);
    if let Some(info) = key_info {
        user.push_str(&format!("键信息: {}\n", info));
    }
    chat_with_system(&user, Some(system))
}

pub fn init_ai() {
    ai_metrics::init();
    if let Err(e) = load_config() {
        ai_log!("加载 LLM 配置失败: {}", e);
    } else {
        ai_log!("AI 模块初始化完成");
    }
}

/// 数据目录被切换/迁移后调用：重新从新目录读取配置与指标。
pub fn reload_for_dir_change() {
    if let Err(e) = load_config() {
        ai_log!("切换目录后加载 LLM 配置失败: {}", e);
    }
    ai_metrics::rebind_to_current_dir();
}

pub fn health_info_for(pid: &str) -> HealthInfo {
    let health = lock_health();
    health.info(pid, Instant::now())
}

pub fn mask_api_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len().max(0));
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars
        .iter()
        .rev()
        .take(4)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    format!("{}…{}", head, tail)
}

/// 测试单个 profile 是否连通：发送一条最小消息并返回耗时与回复（不计入失败健康度）。
pub fn test_profile(id: &str) -> Result<(u64, String), AIError> {
    let cfg = get_config();
    let profile = cfg
        .profiles
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(|| AIError::ConfigError(format!("profile {} 不存在", id)))?;

    let messages = vec![
        ChatMessage {
            role: "system".to_string(),
            content: "回答任何问题都只回复 PONG。".to_string(),
        },
        ChatMessage {
            role: "user".to_string(),
            content: "ping".to_string(),
        },
    ];

    let started = Instant::now();
    let resp = call_one(&profile, &messages)?;
    let duration = started.elapsed().as_millis() as u64;
    let reply = resp
        .choices
        .first()
        .map(|c| c.message.content.clone())
        .unwrap_or_default();

    ai_metrics::record(Record {
        ts: ai_metrics::iso_now(),
        profile_id: id.to_string(),
        role: "test".to_string(),
        method: "test".to_string(),
        input_chars: input_chars(&messages),
        output_chars: reply.chars().count() as u64,
        duration_ms: duration,
        ok: true,
        input_tokens: resp.usage.as_ref().and_then(|u| u.prompt_tokens),
        output_tokens: resp.usage.as_ref().and_then(|u| u.completion_tokens),
        total_tokens: resp.usage.as_ref().and_then(|u| u.total_tokens),
        error: None,
    });

    Ok((duration, reply))
}

// --- 模型管理 API（供前端配置界面 / 未来 openclaw 等调用） ---

pub fn add_or_update_profile(profile: LLMProfile) -> Result<(), AIError> {
    let mut cfg = get_config();
    if let Some(existing) = cfg.profiles.iter_mut().find(|p| p.id == profile.id) {
        *existing = profile;
    } else {
        cfg.profiles.push(profile);
    }
    save_config(&cfg)
}

pub fn remove_profile(id: &str) -> Result<(), AIError> {
    let mut cfg = get_config();
    cfg.profiles.retain(|p| p.id != id);
    if cfg.primary_id.as_deref() == Some(id) {
        cfg.primary_id = None;
    }
    cfg.backup_ids.retain(|bid| bid != id);
    save_config(&cfg)
}

pub fn set_primary(id: Option<&str>) -> Result<(), AIError> {
    let mut cfg = get_config();
    if let Some(pid) = id {
        if !cfg.profiles.iter().any(|p| p.id == pid) {
            return Err(AIError::ConfigError(format!("profile {} 不存在", pid)));
        }
    }
    cfg.primary_id = id.map(|s| s.to_string());
    save_config(&cfg)
}

pub fn set_backups(ids: Vec<String>) -> Result<(), AIError> {
    let cfg = get_config();
    for id in &ids {
        if !cfg.profiles.iter().any(|p| &p.id == id) {
            return Err(AIError::ConfigError(format!(
                "backup profile {} 不存在",
                id
            )));
        }
    }
    let mut new_cfg = cfg;
    new_cfg.backup_ids = ids;
    save_config(&new_cfg)
}
