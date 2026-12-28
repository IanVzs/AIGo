// Copyright (c) 2026 IanVzs. All rights reserved.
//! 大模型测试台：供应商管理、协议适配、五类型能力测试、流式、视频轮询、产物落盘。
//! 与 ai.rs（SQL 生成主备链）完全隔离，使用独立配置文件。

use crate::commands::config::get_data_dir;
use base64::Engine;
use once_cell::sync::Lazy;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::command;
use tauri::ipc::Channel;

const PROVIDERS_FILE: &str = "llm_test_providers.json";
const PROTOCOLS_FILE: &str = "llm_test_protocols.json";
const CONFIG_FILE: &str = "llm_test_config.json";

static LOG_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn log_dir() -> PathBuf {
    get_data_dir().join("logs")
}

fn log_file_path() -> PathBuf {
    log_dir().join("app.log")
}

fn utc_stamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs() as i64;
    let millis = now.subsec_millis();
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        y, m, d, h, mi, s, millis
    )
}

/// 统一写入 <数据目录>/logs/app.log（安装版无控制台，文件日志是事后排查依据）。
/// 同时输出到控制台。
fn log(msg: &str) {
    println!("[APP] {}", msg);
    let _guard = LOG_LOCK.lock();
    let dir = log_dir();
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("app.log");
    // 兼容旧版本：把原来的业务日志合并进 app.log
    let legacy = dir.join("llm_test.log");
    if legacy.exists() && !path.exists() {
        let _ = fs::rename(&legacy, &path);
    }
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > 2 * 1024 * 1024 {
            let _ = fs::rename(&path, dir.join("app.log.1"));
        }
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "[{}] {}", utc_stamp(), msg);
    }
}

#[command]
pub fn llm_test_log_frontend(message: String) -> Result<(), String> {
    log(&format!("[UI] {}", truncate_chars(&message, 2000)));
    Ok(())
}

fn truncate_chars(s: &str, max: usize) -> String {
    let total = s.chars().count();
    if total <= max {
        return s.to_string();
    }
    let head: String = s.chars().take(max).collect();
    format!("{}…(共 {} 字符)", head, total)
}

// ============================================================
// 数据模型
// ============================================================

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct TestModel {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub fetched_at: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TestProvider {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub base_url: String,
    pub api_key: String,
    pub note: String,
    pub models: Vec<TestModel>,
    pub created_at: String,
    pub updated_at: String,
}

impl Default for TestProvider {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            protocol: "chat_completions".to_string(),
            base_url: String::new(),
            api_key: String::new(),
            note: String::new(),
            models: Vec::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MaskedProvider {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub base_url: String,
    pub api_key_masked: String,
    pub note: String,
    pub models: Vec<TestModel>,
    pub created_at: String,
    pub updated_at: String,
}

fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len().max(0));
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().rev().take(4).collect::<String>().chars().rev().collect();
    format!("{}…{}", head, tail)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Endpoint {
    pub method: String,
    pub path: String,
    pub headers: Vec<[String; 2]>,
    /// 响应是否为 SSE 流
    pub sse: bool,
    /// 响应是否为二进制（音频/视频直出）
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ParseRules {
    pub content: String,
    pub reasoning: String,
    pub delta: String,
    pub delta_reasoning: String,
    pub input_tokens: String,
    pub output_tokens: String,
    pub models: String,
    pub image_urls: String,
    pub audio_url: String,
    pub vectors: String,
    pub task_id: String,
    pub status: String,
    pub progress: String,
    pub result_url: String,
    pub status_success: String,
    pub status_failed: String,
}

impl Default for ParseRules {
    fn default() -> Self {
        Self {
            content: String::new(),
            reasoning: String::new(),
            delta: String::new(),
            delta_reasoning: String::new(),
            input_tokens: String::new(),
            output_tokens: String::new(),
            models: String::new(),
            image_urls: String::new(),
            audio_url: String::new(),
            vectors: String::new(),
            task_id: String::new(),
            status: String::new(),
            progress: String::new(),
            result_url: String::new(),
            status_success: String::new(),
            status_failed: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ProtocolConfig {
    pub id: String,
    pub name: String,
    pub builtin: bool,
    /// 协议归类：text / video / image / audio / embedding / other
    pub category: String,
    pub endpoints: HashMap<String, Endpoint>,
    pub parse: ParseRules,
}

impl Default for ProtocolConfig {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            builtin: false,
            category: "text".into(),
            endpoints: HashMap::new(),
            parse: ParseRules::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct ArtifactConfig {
    /// 落盘根目录；为空时回退到 <数据目录>/llm_test_artifacts
    pub artifact_dir: String,
}

// ============================================================
// 存储
// ============================================================

fn config_path(name: &str) -> PathBuf {
    get_data_dir().join(name)
}

fn read_json_or_default<T: Default + serde::de::DeserializeOwned>(name: &str) -> T {
    let path = config_path(name);
    if !path.exists() {
        return T::default();
    }
    match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str::<T>(&content).unwrap_or_else(|e| {
            log(&format!("解析 {} 失败: {}", name, e));
            T::default()
        }),
        Err(e) => {
            log(&format!("读取 {} 失败: {}", name, e));
            T::default()
        }
    }
}

fn write_json(name: &str, value: &impl Serialize) -> Result<(), String> {
    let path = config_path(name);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(value)
        .map_err(|e| format!("序列化 {} 失败: {}", name, e))?;
    // 与项目其它 save 命令（ai.rs::save_config / config.rs::save_*）保持一致的写法
    fs::write(&path, text).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            format!(
                "写入 {} 失败: {}\n\n{}",
                path.to_string_lossy(),
                e,
                diagnose_write_denied(&path)
            )
        } else {
            format!("写入 {} 失败: {}", path.to_string_lossy(), e)
        }
    })
}

/// 写入被系统拒绝时，收集当前进程的写入能力诊断信息（随错误返回给前端）。
/// 外部工具无法观察应用进程的令牌/沙箱状态，只有进程自己能报告这些事实。
fn diagnose_write_denied(path: &Path) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push("[写入诊断]".into());

    // 1. 目标名在文件系统中的真实状态（delete-pending / 隐藏 / 重解析点时写入会返回拒绝访问）
    match fs::symlink_metadata(path) {
        Ok(meta) => lines.push(format!(
            "目标名已存在: 是（{:?}）——可能处于删除挂起、隐藏/只读或为重解析点",
            meta
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            lines.push("目标名已存在: 否（属于在该目录新建文件被拒）".into())
        }
        Err(e) => lines.push(format!("目标名状态: 未知（{}）", e)),
    }

    // 2. 进程身份：完整性级别（S-1-16-*）与沙箱/应用容器（S-1-15-2-*）
    let mut token_lines: Vec<String> = Vec::new();
    if let Ok(out) = std::process::Command::new("whoami").arg("/groups").output() {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            if line.contains("S-1-16-") || line.contains("S-1-15-2-") || line.contains("S-1-5-32-544") {
                token_lines.push(line.trim().to_string());
            }
        }
    }
    if token_lines.is_empty() {
        lines.push("进程身份: 无法读取（whoami /groups 无输出）".into());
    } else {
        lines.push("进程身份:".into());
        for l in token_lines {
            lines.push(format!("  {}", l));
        }
    }

    // 3. 各候选目录的实际可写性
    let pid = std::process::id();
    let mut candidates: Vec<(&str, PathBuf)> = Vec::new();
    if let Some(dir) = path.parent() {
        candidates.push(("数据目录", dir.to_path_buf()));
        candidates.push(("数据目录/llm_test_artifacts", dir.join("llm_test_artifacts")));
        if let Some(up) = dir.parent() {
            candidates.push(("数据目录的上级", up.to_path_buf()));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(("程序所在目录", dir.to_path_buf()));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(("当前工作目录", cwd));
    }
    candidates.push(("临时目录", std::env::temp_dir()));
    if let Some(dir) = dirs::config_dir() {
        candidates.push(("Roaming 配置目录/ai-go", dir.join("ai-go")));
    }
    for (label, dir) in candidates {
        let probe = dir.join(format!("_llm_probe_{}.tmp", pid));
        let made_dir = fs::create_dir_all(&dir).is_ok();
        let result = fs::write(&probe, b"probe");
        let _ = fs::remove_file(&probe);
        let verdict = match result {
            Ok(_) => "可写".to_string(),
            Err(e) => format!("不可写（{}）", e),
        };
        lines.push(format!(
            "{} [{}]: {}{}",
            label,
            dir.to_string_lossy(),
            verdict,
            if made_dir { "" } else { "（且无法创建该目录）" }
        ));
    }
    log(&lines.join("\n"));
    lines.join("\n")
}

fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // 用秒数生成稳定的 ISO 样式字符串（秒级足够展示）
    format!("ts-{}", secs)
}

fn load_providers() -> Vec<TestProvider> {
    #[derive(Deserialize, Default)]
    struct Wrap {
        #[serde(default)]
        providers: Vec<TestProvider>,
    }
    read_json_or_default::<Wrap>(PROVIDERS_FILE).providers
}

fn save_providers(items: &[TestProvider]) -> Result<(), String> {
    #[derive(Serialize)]
    struct Wrap<'a> {
        providers: &'a [TestProvider],
    }
    write_json(PROVIDERS_FILE, &Wrap { providers: items })
}

fn load_custom_protocols() -> Vec<ProtocolConfig> {
    #[derive(Deserialize, Default)]
    struct Wrap {
        #[serde(default)]
        protocols: Vec<ProtocolConfig>,
    }
    read_json_or_default::<Wrap>(PROTOCOLS_FILE).protocols
}

fn save_custom_protocols(items: &[ProtocolConfig]) -> Result<(), String> {
    #[derive(Serialize)]
    struct Wrap<'a> {
        protocols: &'a [ProtocolConfig],
    }
    write_json(PROTOCOLS_FILE, &Wrap { protocols: items })
}

fn load_artifact_config() -> ArtifactConfig {
    read_json_or_default::<ArtifactConfig>(CONFIG_FILE)
}

pub fn artifact_root() -> PathBuf {
    let cfg = load_artifact_config();
    if cfg.artifact_dir.trim().is_empty() {
        get_data_dir().join("llm_test_artifacts")
    } else {
        PathBuf::from(cfg.artifact_dir)
    }
}

// ============================================================
// 轻量 JSONPath：支持 $.a.b[0].c / $.data[*].id / $['key']
// ============================================================

fn split_key(rest: &str) -> (String, &str) {
    let mut end = rest.len();
    for (i, ch) in rest.char_indices() {
        if ch == '.' || ch == '[' {
            end = i;
            break;
        }
    }
    (rest[..end].to_string(), &rest[end..])
}

fn jsonpath(value: &Value, path: &str) -> Vec<Value> {
    let mut cur = vec![value.clone()];
    let mut rest = path.trim();
    if rest.starts_with('$') {
        rest = &rest[1..];
    }
    while !rest.is_empty() {
        if rest.starts_with('.') || rest.starts_with('[') {
            if rest.starts_with('.') {
                rest = &rest[1..];
                let (key, r) = split_key(rest);
                let mut next = Vec::new();
                for v in &cur {
                    if let Some(m) = v.as_object() {
                        if let Some(found) = m.get(&key) {
                            next.push(found.clone());
                        }
                    }
                }
                cur = next;
                rest = r;
            } else {
                let end = match rest.find(']') {
                    Some(e) => e,
                    None => break,
                };
                let inside = rest[1..end].trim();
                let r = &rest[end + 1..];
                let mut next = Vec::new();
                if inside == "*" {
                    for v in &cur {
                        if let Some(a) = v.as_array() {
                            for item in a {
                                next.push(item.clone());
                            }
                        } else if let Some(m) = v.as_object() {
                            for (_, item) in m {
                                next.push(item.clone());
                            }
                        }
                    }
                } else if let Ok(idx) = inside.parse::<usize>() {
                    for v in &cur {
                        if let Some(a) = v.as_array() {
                            if let Some(item) = a.get(idx) {
                                next.push(item.clone());
                            }
                        }
                    }
                } else {
                    let key = inside.trim_matches(|c| c == '\'' || c == '"');
                    for v in &cur {
                        if let Some(m) = v.as_object() {
                            if let Some(found) = m.get(key) {
                                next.push(found.clone());
                            }
                        }
                    }
                }
                cur = next;
                rest = r;
            }
        } else {
            let (key, r) = split_key(rest);
            let mut next = Vec::new();
            for v in &cur {
                if let Some(m) = v.as_object() {
                    if let Some(found) = m.get(&key) {
                        next.push(found.clone());
                    }
                }
            }
            cur = next;
            rest = r;
        }
    }
    cur
}

fn value_as_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Array(a) => {
            let parts: Vec<String> = a.iter().filter_map(value_as_text).collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n"))
            }
        }
        _ => None,
    }
}

fn pick_first(value: &Value, path: &str) -> Option<String> {
    pick_all(value, path).into_iter().next()
}

fn pick_all(value: &Value, path: &str) -> Vec<String> {
    if path.trim().is_empty() {
        return Vec::new();
    }
    // 支持用 || 分隔多个候选路径：返回第一个能取到值的路径的结果
    let mut out = Vec::new();
    for part in path.split("||") {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        out = jsonpath(value, p).iter().filter_map(value_as_text).collect();
        if !out.is_empty() {
            return out;
        }
    }
    out
}

/// 提取 HTTP 200 但业务失败（如 code != 200 / data.errors）时的错误信息
fn extract_business_error(value: &Value) -> Option<String> {
    let code = pick_first(value, "$.code");
    let code_is_err = match code.as_deref() {
        Some(c) => !c.is_empty() && c != "200" && c != "0",
        None => false,
    };
    let err_paths = pick_all(value, "$.data.errors[*].path");
    let err_msgs = pick_all(value, "$.data.errors[*].message");
    let errors: Vec<String> = err_paths
        .iter()
        .zip(err_msgs.iter())
        .map(|(p, m)| format!("{}: {}", p, m))
        .collect();
    if !code_is_err && errors.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    if code_is_err {
        if let Some(c) = code {
            parts.push(format!("code {}", c));
        }
    }
    if let Some(m) = pick_first(value, "$.message") {
        if !m.trim().is_empty() {
            parts.push(m.trim().to_string());
        }
    }
    if !errors.is_empty() {
        parts.push(errors.join("; "));
    }
    Some(parts.join(" · "))
}

// ============================================================
// 预设协议
// ============================================================

fn ep(method: &str, path: &str, headers: Vec<[String; 2]>) -> Endpoint {
    Endpoint {
        method: method.to_string(),
        path: path.to_string(),
        headers,
        sse: false,
        binary: false,
    }
}

fn bearer() -> Vec<[String; 2]> {
    vec![
        ["Authorization".into(), "Bearer {api_key}".into()],
        ["Content-Type".into(), "application/json".into()],
    ]
}

fn builtin_protocols() -> Vec<ProtocolConfig> {
    let mut out = Vec::new();

    // Chat Completions (OpenAI / DeepSeek / Kimi / 火山兼容网关 …)
    let mut p = ProtocolConfig {
        id: "chat_completions".into(),
        name: "Chat Completions".into(),
        builtin: true,
        category: "text".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            content: "$.choices[0].message.content".into(),
            reasoning: "$.choices[0].message.reasoning_content".into(),
            delta: "$.choices[0].delta.content".into(),
            delta_reasoning: "$.choices[0].delta.reasoning_content".into(),
            input_tokens: "$.usage.prompt_tokens".into(),
            output_tokens: "$.usage.completion_tokens".into(),
            models: "$.data[*].id".into(),
            image_urls: "$.data[*].url".into(),
            vectors: "$.data[*].embedding".into(),
            task_id: "$.id".into(),
            status: "$.status".into(),
            progress: "$.progress".into(),
            result_url: "$.video_url".into(),
            status_success: "succeeded".into(),
            status_failed: "failed".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("text".into(), ep("POST", "/chat/completions", bearer()));
    let mut text_sse = ep("POST", "/chat/completions", bearer());
    text_sse.sse = true;
    p.endpoints.insert("text_stream".into(), text_sse);
    p.endpoints.insert("image".into(), ep("POST", "/images/generations", bearer()));
    p.endpoints.insert("embedding".into(), ep("POST", "/embeddings", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/videos", bearer()));
    p.endpoints.insert("video_poll".into(), ep("GET", "/videos/{task_id}", bearer()));
    let mut audio = ep("POST", "/audio/speech", bearer());
    audio.binary = true;
    p.endpoints.insert("audio".into(), audio);
    out.push(p);

    // Messages (Anthropic)
    let mut p = ProtocolConfig {
        id: "messages".into(),
        name: "Messages (Anthropic)".into(),
        builtin: true,
        category: "text".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            content: "$.content[0].text".into(),
            delta: "$.delta.text".into(),
            input_tokens: "$.usage.input_tokens".into(),
            output_tokens: "$.usage.output_tokens".into(),
            models: "$.data[*].id".into(),
            status_success: "succeeded".into(),
            status_failed: "failed".into(),
            ..Default::default()
        },
    };
    let anth_headers = || {
        vec![
            ["x-api-key".into(), "{api_key}".into()],
            ["anthropic-version".into(), "2023-06-01".into()],
            ["Content-Type".into(), "application/json".into()],
        ]
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", anth_headers()));
    p.endpoints.insert("text".into(), ep("POST", "/messages", anth_headers()));
    let mut text_sse = ep("POST", "/messages", anth_headers());
    text_sse.sse = true;
    p.endpoints.insert("text_stream".into(), text_sse);
    out.push(p);

    // Responses (OpenAI Responses API)
    let mut p = ProtocolConfig {
        id: "responses".into(),
        name: "Responses".into(),
        builtin: true,
        category: "text".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            content: "$.output[1].content[0].text".into(),
            delta: "$.delta".into(),
            input_tokens: "$.usage.input_tokens".into(),
            output_tokens: "$.usage.output_tokens".into(),
            models: "$.data[*].id".into(),
            status_success: "completed".into(),
            status_failed: "failed".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("text".into(), ep("POST", "/responses", bearer()));
    let mut text_sse = ep("POST", "/responses", bearer());
    text_sse.sse = true;
    p.endpoints.insert("text_stream".into(), text_sse);
    out.push(p);

    // generateContent (Gemini)
    let mut p = ProtocolConfig {
        id: "generate_content".into(),
        name: "generateContent (Gemini)".into(),
        builtin: true,
        category: "text".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            content: "$.candidates[0].content.parts[*].text".into(),
            delta: "$.candidates[0].content.parts[*].text".into(),
            input_tokens: "$.usageMetadata.promptTokenCount".into(),
            output_tokens: "$.usageMetadata.candidatesTokenCount".into(),
            models: "$.models[*].name".into(),
            vectors: "$.embedding.values".into(),
            status_success: "succeeded".into(),
            status_failed: "failed".into(),
            ..Default::default()
        },
    };
    let gem_headers = || vec![["x-goog-api-key".into(), "{api_key}".into()], ["Content-Type".into(), "application/json".into()]];
    p.endpoints.insert("list".into(), ep("GET", "/models", gem_headers()));
    p.endpoints.insert("text".into(), ep("POST", "/models/{model}:generateContent", gem_headers()));
    let mut text_sse = ep("POST", "/models/{model}:streamGenerateContent", gem_headers());
    text_sse.sse = true;
    p.endpoints.insert("text_stream".into(), text_sse);
    p.endpoints.insert("embedding".into(), ep("POST", "/models/{model}:embedContent", gem_headers()));
    out.push(p);

    // Images (OpenAI 兼容)
    let mut p = ProtocolConfig {
        id: "openai_image".into(),
        name: "Images (OpenAI 兼容)".into(),
        builtin: true,
        category: "image".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            image_urls: "$.data[*].url".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("image".into(), ep("POST", "/images/generations", bearer()));
    out.push(p);

    // Audio (OpenAI 兼容)
    let mut p = ProtocolConfig {
        id: "openai_audio".into(),
        name: "Audio (OpenAI 兼容)".into(),
        builtin: true,
        category: "audio".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            audio_url: "$.data[*].url".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    let mut audio_ep = ep("POST", "/audio/speech", bearer());
    audio_ep.binary = true;
    p.endpoints.insert("audio".into(), audio_ep);
    out.push(p);

    // Embeddings (OpenAI 兼容)
    let mut p = ProtocolConfig {
        id: "openai_embedding".into(),
        name: "Embeddings (OpenAI 兼容)".into(),
        builtin: true,
        category: "embedding".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            vectors: "$.data[*].embedding".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("embedding".into(), ep("POST", "/embeddings", bearer()));
    out.push(p);

    // 小马算力视频协议（/v1/aigc/video/generate + /v1/aigc/tasks/{task_id}）
    let mut p = ProtocolConfig {
        id: "tokenpony_video".into(),
        name: "小马算力视频".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.data.id".into(),
            status: "$.data.task_status".into(),
            result_url: "$.data.result.output||$.data.result.result".into(),
            status_success: "COMPLETED".into(),
            status_failed: "FAILED,CANCELED".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/aigc/video/generate", bearer()));
    p.endpoints.insert("video_poll".into(), ep("GET", "/aigc/tasks/{task_id}", bearer()));
    out.push(p);

    // Wan 官方协议（DashScope 原生路径 /api/v1/...，兼容 TopenRouter 等网关）
    // 小马算力的 DashScope 兼容挂载用「请求路径覆盖 + 轮询路径覆盖」接入，不再单独设协议
    let mut p = ProtocolConfig {
        id: "wan_video".into(),
        name: "Wan 官方 (DashScope)".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.output.task_id".into(),
            status: "$.output.task_status".into(),
            result_url: "$.output.video_url".into(),
            status_success: "SUCCEEDED".into(),
            status_failed: "FAILED,CANCELED,UNKNOWN".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    let mut wan_create_headers = bearer();
    wan_create_headers.push(["X-DashScope-Async".into(), "enable".into()]);
    p.endpoints.insert(
        "video".into(),
        ep(
            "POST",
            "/api/v1/services/aigc/video-generation/video-synthesis",
            wan_create_headers,
        ),
    );
    p.endpoints.insert(
        "video_poll".into(),
        ep("GET", "/api/v1/tasks/{task_id}", bearer()),
    );
    out.push(p);

    // MiniMax-H3（官方 /v2 契约，TopenRouter 网关兼容）
    let mut p = ProtocolConfig {
        id: "minimax_h3_video".into(),
        name: "MiniMax-H3（官方 /v2）".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.task_id".into(),
            status: "$.task.status".into(),
            result_url: "$.task.content.url".into(),
            status_success: "succeeded".into(),
            status_failed: "failed,cancelled".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/v1/models", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/v2/video_generation", bearer()));
    p.endpoints.insert(
        "video_poll".into(),
        ep("GET", "/v2/query/video_generation/{task_id}", bearer()),
    );
    out.push(p);

    // Kling（可灵官方新接口，3.0 / 3.0-Turbo / 3.0-Omni / 4.0 / 4.0-Flash / 4.5-Preview 统一结构；
    // 路径中的模型名与形态（text/image/omni/motion-control）由前端按当前模型写入）
    let mut p = ProtocolConfig {
        id: "kling3_video".into(),
        name: "Kling（官方）".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.data.id".into(),
            status: "$.data[0].status||$.data.status".into(),
            result_url: "$.data[0].outputs[*].url||$.data[0].outputs[0].url".into(),
            status_success: "succeeded".into(),
            status_failed: "failed".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/v1/models", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/text-to-video/{model}", bearer()));
    p.endpoints.insert("video_poll".into(), ep("GET", "/tasks?task_ids={task_id}", bearer()));
    out.push(p);

    // Sand AI 原生协议（magi-2 模型真实来源，https://api.sandai.cn）
    // POST /v2/generations 创建（202 + Location），GET /v2/generations/{id} 轮询
    // parts 数组（text + reference_image/video/audio，素材用 assetId 或 url），结果 output.videoUrl
    let mut p = ProtocolConfig {
        id: "sand_video".into(),
        name: "Sand AI (magi-2 原生)".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.id".into(),
            status: "$.status".into(),
            result_url: "$.output.videoUrl".into(),
            status_success: "succeeded".into(),
            status_failed: "failed,canceled".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/v2/models", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/v2/generations", bearer()));
    p.endpoints.insert("video_poll".into(), ep("GET", "/v2/generations/{task_id}", bearer()));
    out.push(p);

    // 火山方舟 (Ark) contents/generations/tasks 兼容协议
    // 方舟官方、tokenpony 挂载的 magi-2 等多家都用这一套结构；Base 填到 .../api/v3 即可。
    let mut p = ProtocolConfig {
        id: "ark_video".into(),
        name: "火山方舟 (Ark)".into(),
        builtin: true,
        category: "video".into(),
        endpoints: HashMap::new(),
        parse: ParseRules {
            models: "$.data[*].id".into(),
            task_id: "$.id".into(),
            status: "$.status".into(),
            result_url: "$.content.video_url".into(),
            status_success: "succeeded".into(),
            status_failed: "failed,cancelled,expired".into(),
            ..Default::default()
        },
    };
    p.endpoints.insert("list".into(), ep("GET", "/models", bearer()));
    p.endpoints.insert("video".into(), ep("POST", "/contents/generations/tasks", bearer()));
    p.endpoints.insert("video_poll".into(), ep("GET", "/contents/generations/tasks/{task_id}", bearer()));
    out.push(p);

    out
}

fn resolve_protocol(id: &str) -> Option<ProtocolConfig> {
    if let Some(p) = builtin_protocols().into_iter().find(|p| p.id == id) {
        return Some(p);
    }
    load_custom_protocols().into_iter().find(|p| p.id == id)
}

// ============================================================
// HTTP 请求工具
// ============================================================

static HTTP: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .user_agent("aigo-llm-test/1.0")
        .timeout(Duration::from_secs(10))
        .build()
        .expect("failed to build llm-test http client")
});

/// 产物下载专用客户端：视频动辄数 MB~数十 MB，不能用 API 的 10 秒超时，
/// 否则大文件会被中途掐断，表现为 "error decoding response body"。
/// 禁用压缩解码，避免少数 CDN 的畸形 Content-Encoding 导致解码失败。
fn artifact_download_headers() -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT_ENCODING,
        reqwest::header::HeaderValue::from_static("identity"),
    );
    headers
}

static DOWNLOAD_HTTP: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .user_agent("aigo-llm-test/1.0")
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(30))
        .default_headers(artifact_download_headers())
        .build()
        .expect("failed to build artifact download http client")
});

/// 本机回环地址的产物下载客户端：显式绕过系统代理。
/// 部分环境开了系统代理但未把 127.0.0.1 放进绕过表，浏览器能访问的本地 URL
/// 走 reqwest 会被代理拦掉（表现为产物下载失败）。
static DOWNLOAD_HTTP_DIRECT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .no_proxy()
        .user_agent("aigo-llm-test/1.0")
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(30))
        .default_headers(artifact_download_headers())
        .build()
        .expect("failed to build direct artifact download http client")
});

fn is_loopback_url(url: &str) -> bool {
    let rest = url.split("://").nth(1).unwrap_or("");
    let authority = rest.split('/').next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().unwrap_or(host_port).trim_start_matches('[')
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "::1")
}

/// 只保留 Base URL 的 scheme://host[:port]，丢弃其中的路径 / 查询 / 片段。
/// 手填「请求路径覆盖」时，填入的 path 通常是完整接口路径（自带 /v1、/api/v1 等），
/// 而 Base URL 一般填成 .../v1，直接拼接会产生 /v1/v1/... 之类的错误地址。
fn base_origin(base: &str) -> String {
    let s = base.trim();
    if let Ok(mut u) = reqwest::Url::parse(s) {
        u.set_path("");
        u.set_query(None);
        u.set_fragment(None);
        return u.as_str().trim_end_matches('/').to_string();
    }
    if let Some(idx) = s.find("://") {
        let rest = &s[idx + 3..];
        let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
        return format!("{}://{}", &s[..idx + 3], authority);
    }
    s.trim_end_matches('/').to_string()
}

/// 计算最终请求地址：
/// - `override_path` 非空：只取 Base URL 的 host，拼覆盖路径；
/// - `strip_base_uri` 为真但覆盖路径为空：仍只取 host，拼协议默认路径（例如只填了下发路径覆盖、
///   轮询用默认路径时，避免 Base URL 的 /v1 与默认路径叠加）；
/// - 两者都为假：沿用协议默认路径与 Base URL 拼接（保留原有兼容裁剪）。
fn resolve_endpoint_url(
    base: &str,
    default_path: &str,
    override_path: &str,
    model: &str,
    task_id: &str,
    strip_base_uri: bool,
) -> String {
    let override_path = override_path.trim();
    if override_path.is_empty() && !strip_base_uri {
        return resolve_url(base, default_path, model, task_id);
    }
    let origin = base_origin(base);
    let path = if override_path.is_empty() { default_path } else { override_path };
    resolve_url(&origin, path, model, task_id)
}

fn resolve_url(base: &str, path: &str, model: &str, task_id: &str) -> String {
    let mut p = path.replace("{model}", model).replace("{task_id}", task_id);
    if p.starts_with("http://") || p.starts_with("https://") {
        return p;
    }
    if !p.starts_with('/') {
        p.insert(0, '/');
    }
    let mut b = base.trim_end_matches('/').to_string();
    // 兼容 Base URL 写法：DashScope 的 Base 可能填成 .../api/v1，此时路径 /api/v1/... 不再重复拼接
    if b.ends_with("/api/v1") && p.starts_with("/api/v1/") {
        let cut = b.len() - 7;
        b.truncate(cut);
    } else if b.ends_with("/v1")
        && (p.starts_with("/v1/")
            || p.starts_with("/v2/")
            || p.starts_with("/api/")
            || p.starts_with("/v1beta/")
            // Kling 原生路由挂在根路径（/text-to-video/{model}、/tasks），Base 带 /v1 时不能叠加
            || p.starts_with("/text-to-video/")
            || p.starts_with("/image-to-video/")
            || p.starts_with("/omni-video/")
            || p.starts_with("/motion-control/")
            || p.starts_with("/tasks")
            || p.starts_with("/kling/"))
    {
        // 兼容把 Base 填成 .../v1：接口路径自身已带版本前缀（如 minimax_h3_video 的 /v1/models、
        // /v2/...、/api/...、/v1beta/...）时不再叠加 /v1，避免出现 .../v1/v1/models
        let cut = b.len() - 3;
        b.truncate(cut);
    }
    format!("{}{}", b, p)
}

fn apply_headers(
    mut builder: reqwest::blocking::RequestBuilder,
    headers: &[[String; 2]],
    api_key: &str,
) -> reqwest::blocking::RequestBuilder {
    for pair in headers {
        let value = pair[1].replace("{api_key}", api_key);
        builder = builder.header(&pair[0], value);
    }
    builder
}

struct HttpOutcome {
    status: u16,
    content_type: String,
    text: String,
    bytes: Vec<u8>,
}

fn send_request(
    method: &str,
    url: &str,
    headers: &[[String; 2]],
    api_key: &str,
    body: Option<&str>,
) -> Result<HttpOutcome, String> {
    let builder = match method.to_ascii_uppercase().as_str() {
        "POST" => HTTP.post(url),
        "PUT" => HTTP.put(url),
        "DELETE" => HTTP.delete(url),
        _ => HTTP.get(url),
    };
    let mut builder = apply_headers(builder, headers, api_key);
    if let Some(b) = body {
        builder = builder.body(b.to_string());
    }
    let masked_headers: Vec<String> = headers
        .iter()
        .map(|p| format!("{}: {}", p[0], p[1].replace("{api_key}", &mask_key(api_key))))
        .collect();
    log(&format!(
        "REQ {} {}\n  headers: {}\n  body: {}",
        method.to_ascii_uppercase(),
        url,
        masked_headers.join(" | "),
        truncate_chars(body.unwrap_or(""), 6000)
    ));
    let started = Instant::now();
    let resp = match builder.send() {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("请求失败 [{} {}] ({}ms): {}", method.to_ascii_uppercase(), url, started.elapsed().as_millis(), e);
            log(&format!("ERR {}", msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = match resp.bytes() {
        Ok(b) => b.to_vec(),
        Err(e) => {
            let msg = format!("读取响应失败 [{} {}] HTTP {}: {}", method.to_ascii_uppercase(), url, status, e);
            log(&format!("ERR {}", msg));
            return Err(msg);
        }
    };
    let text = String::from_utf8_lossy(&bytes).to_string();
    log(&format!(
        "RES {} {} -> HTTP {} ({}ms) ct={} body={}",
        method.to_ascii_uppercase(),
        url,
        status,
        started.elapsed().as_millis(),
        if content_type.is_empty() { "-" } else { &content_type },
        truncate_chars(&text, 6000)
    ));
    Ok(HttpOutcome {
        status,
        content_type,
        text,
        bytes,
    })
}

fn parse_json_loose(text: &str) -> Result<Value, String> {
    let trimmed = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Ok(v);
    }
    // SSE 文本：提取第一行 data: 后的 JSON，便于解析预览
    for line in trimmed.lines() {
        let l = line.trim();
        if let Some(rest) = l.strip_prefix("data:") {
            let r = rest.trim();
            if r == "[DONE]" || r.is_empty() {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(r) {
                return Ok(v);
            }
        }
    }
    Err("响应不是合法 JSON，已展示原始返回".to_string())
}

// ============================================================
// 产物落盘
// ============================================================

#[derive(Debug, Clone, Serialize)]
pub struct SavedFile {
    pub path: String,
    pub name: String,
    pub kind: String,
}

fn safe_filename(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(60)
        .collect()
}

fn ext_from_content_type(ct: &str, fallback: &str) -> String {
    let low = ct.to_ascii_lowercase();
    if low.contains("image/png") {
        "png"
    } else if low.contains("image/jpeg") || low.contains("image/jpg") {
        "jpg"
    } else if low.contains("image/webp") {
        "webp"
    } else if low.contains("image/gif") {
        "gif"
    } else if low.contains("audio/mpeg") || low.contains("audio/mp3") {
        "mp3"
    } else if low.contains("audio/wav") {
        "wav"
    } else if low.contains("audio/ogg") {
        "ogg"
    } else if low.contains("video/mp4") {
        "mp4"
    } else if low.contains("video/webm") {
        "webm"
    } else {
        fallback
    }
    .to_string()
}

fn save_bytes_artifact(kind: &str, bytes: Vec<u8>, ext: &str, meta: &Value) -> Result<SavedFile, String> {
    let dir = artifact_root().join(kind);
    if let Err(e) = fs::create_dir_all(&dir) {
        let msg = format!("创建产物目录 {} 失败: {}", dir.to_string_lossy(), e);
        log(&format!("ARTIFACT error: {}", msg));
        return Err(msg);
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let stem = format!("{}_{}", safe_filename(kind), stamp);
    let name = format!("{}.{}", stem, ext);
    let path = dir.join(&name);
    if let Err(e) = fs::write(&path, &bytes) {
        let msg = format!("写入产物 {} 失败: {}", path.to_string_lossy(), e);
        log(&format!("ARTIFACT error: {}", msg));
        return Err(msg);
    }
    let meta_path = dir.join(format!("{}.json", stem));
    if let Err(e) = fs::write(&meta_path, serde_json::to_string_pretty(meta).unwrap_or_default()) {
        log(&format!("ARTIFACT meta write failed {}: {}", meta_path.to_string_lossy(), e));
    }
    log(&format!("ARTIFACT saved {} ({} bytes)", path.to_string_lossy(), bytes.len()));
    Ok(SavedFile {
        path: path.to_string_lossy().to_string(),
        name,
        kind: kind.to_string(),
    })
}

fn save_data_url_artifact(kind: &str, data_url: &str, meta: &Value) -> Result<SavedFile, String> {
    let (head, data) = data_url
        .split_once(',')
        .ok_or_else(|| "data URL 格式错误".to_string())?;
    let mime = head.trim_start_matches("data:").split(';').next().unwrap_or("");
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("base64 解码失败: {}", e))?;
    let ext = ext_from_content_type(mime, "bin");
    save_bytes_artifact(kind, bytes, &ext, meta)
}

fn same_host(a: &str, b: &str) -> bool {
    match (reqwest::Url::parse(a), reqwest::Url::parse(b)) {
        (Ok(ua), Ok(ub)) => match (ua.host_str(), ub.host_str()) {
            (Some(ha), Some(hb)) => ha.eq_ignore_ascii_case(hb),
            _ => false,
        },
        _ => false,
    }
}

/// 结果地址补全：完整 http(s)/data URL 原样使用；相对路径（如 /files/xxx.mp4）按 Base URL 的 Host 补全。
fn resolve_artifact_url(url: &str, base_url: &str) -> String {
    let u = url.trim();
    if u.is_empty() || u.starts_with("http://") || u.starts_with("https://") || u.starts_with("data:") {
        return u.to_string();
    }
    let origin = base_origin(base_url);
    if u.starts_with('/') {
        format!("{}{}", origin, u)
    } else {
        format!("{}/{}", origin, u)
    }
}

fn save_artifact_from_url(
    kind: &str,
    url: &str,
    meta: &Value,
    provider: &TestProvider,
) -> Result<SavedFile, String> {
    let resolved = resolve_artifact_url(url, &provider.base_url);
    if resolved.starts_with("data:") {
        return save_data_url_artifact(kind, &resolved, meta);
    }
    if !resolved.starts_with("http://") && !resolved.starts_with("https://") {
        return Err(format!("结果地址格式不支持: {}", truncate_chars(url, 120)));
    }
    save_url_artifact(kind, &resolved, meta, provider)
}

fn save_url_artifact(
    kind: &str,
    url: &str,
    meta: &Value,
    provider: &TestProvider,
) -> Result<SavedFile, String> {
    log(&format!("DOWNLOAD start {} ({})", truncate_chars(url, 200), kind));
    let dl_started = Instant::now();
    let client = if is_loopback_url(url) { &*DOWNLOAD_HTTP_DIRECT } else { &*DOWNLOAD_HTTP };
    let resp = match client.get(url).send() {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("下载产物失败: {}", e);
            log(&format!("DOWNLOAD error: {}", msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    // 部分 new-api 挂载的 /files/... 需要同平台鉴权：仅在结果地址与 Base URL 同主机、
    // 且首次 401/403 时带供应商 API Key 重试一次（不把 Key 发给第三方 CDN）。
    let resp = if (status == 401 || status == 403)
        && same_host(url, &provider.base_url)
        && !provider.api_key.trim().is_empty()
    {
        log(&format!("DOWNLOAD retry with auth on HTTP {} {}", status, truncate_chars(url, 200)));
        match client.get(url).bearer_auth(&provider.api_key).send() {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("下载产物失败: {}", e);
                log(&format!("DOWNLOAD error: {}", msg));
                return Err(msg);
            }
        }
    } else {
        resp
    };
    let status = resp.status().as_u16();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = match resp.bytes() {
        Ok(b) => b.to_vec(),
        Err(e) => {
            let msg = format!("读取下载内容失败: {}", e);
            log(&format!("DOWNLOAD error: {}", msg));
            return Err(msg);
        }
    };
    if !(200..300).contains(&status) {
        let msg = format!(
            "下载产物 HTTP {}: {}",
            status,
            truncate_chars(&String::from_utf8_lossy(&bytes), 300)
        );
        log(&format!("DOWNLOAD error: {}", msg));
        return Err(msg);
    }
    log(&format!(
        "DOWNLOAD ok HTTP {} ct={} {} bytes in {}ms",
        status,
        ct,
        bytes.len(),
        dl_started.elapsed().as_millis()
    ));
    let ext = ext_from_content_type(&ct, "bin");
    save_bytes_artifact(kind, bytes, &ext, meta)
}

// ============================================================
// 测试结果类型
// ============================================================

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub ok: bool,
    pub text: String,
    pub reasoning: String,
    pub raw: String,
    pub parsed: Option<Value>,
    pub parse_mismatch: bool,
    pub error: Option<String>,
    pub latency_ms: u64,
    pub usage: Usage,
    pub files: Vec<SavedFile>,
    pub chunks: Vec<String>,
    pub task_id: String,
    pub status: String,
    pub progress: Option<f64>,
}

impl Default for RunResult {
    fn default() -> Self {
        Self {
            ok: false,
            text: String::new(),
            reasoning: String::new(),
            raw: String::new(),
            parsed: None,
            parse_mismatch: false,
            error: None,
            latency_ms: 0,
            usage: Usage::default(),
            files: Vec::new(),
            chunks: Vec::new(),
            task_id: String::new(),
            status: String::new(),
            progress: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum TextStreamEvent {
    Chunk { index: usize, raw: String },
    Delta { text: String, reasoning: String },
    Done { result: RunResult },
    Error { error: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum VideoStreamEvent {
    Round {
        index: usize,
        request: String,
        response: String,
        status: String,
        progress: Option<f64>,
    },
    Done { result: RunResult },
    Error { error: String },
}

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunArgs {
    pub provider_id: String,
    pub protocol_id: String,
    pub model_id: String,
    pub kind: String,
    pub body: String,
    pub endpoint_path: String,
    pub parse_overrides: Option<ParseRules>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestPreview {
    pub method: String,
    pub url: String,
    pub headers: Vec<[String; 2]>,
}

impl Default for RunArgs {
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            protocol_id: "chat_completions".into(),
            model_id: String::new(),
            kind: "text".into(),
            body: String::new(),
            endpoint_path: String::new(),
            parse_overrides: None,
        }
    }
}

fn provider_by_id(id: &str) -> Result<TestProvider, String> {
    load_providers()
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("供应商不存在: {}", id))
}

fn merged_rules(protocol: &ProtocolConfig, overrides: Option<ParseRules>) -> ParseRules {
    match overrides {
        None => protocol.parse.clone(),
        Some(o) => {
            let mut r = protocol.parse.clone();
            macro_rules! merge {
                ($field:ident) => {
                    if !o.$field.trim().is_empty() {
                        r.$field = o.$field.clone();
                    }
                };
            }
            merge!(content);
            merge!(reasoning);
            merge!(delta);
            merge!(delta_reasoning);
            merge!(input_tokens);
            merge!(output_tokens);
            merge!(models);
            merge!(image_urls);
            merge!(audio_url);
            merge!(vectors);
            merge!(task_id);
            merge!(status);
            merge!(progress);
            merge!(result_url);
            merge!(status_success);
            merge!(status_failed);
            r
        }
    }
}

fn build_meta(provider: &TestProvider, model: &str, kind: &str, prompt: &str, raw: &str) -> Value {
    serde_json::json!({
        "provider": provider.name,
        "provider_id": provider.id,
        "model": model,
        "kind": kind,
        "prompt": prompt,
        "created_at": now_iso(),
        "raw_response": raw,
    })
}

// ============================================================
// 命令：配置 / CRUD
// ============================================================

#[command]
pub fn llm_test_get_config() -> Result<ArtifactConfig, String> {
    Ok(load_artifact_config())
}

#[command]
pub fn llm_test_set_artifact_dir(path: String) -> Result<ArtifactConfig, String> {
    let cfg = ArtifactConfig { artifact_dir: path.trim().to_string() };
    write_json(CONFIG_FILE, &cfg)?;
    Ok(cfg)
}

#[command]
pub fn llm_test_list_providers() -> Result<Vec<MaskedProvider>, String> {
    Ok(load_providers()
        .into_iter()
        .map(|p| MaskedProvider {
            id: p.id,
            name: p.name,
            protocol: p.protocol,
            base_url: p.base_url,
            api_key_masked: mask_key(&p.api_key),
            note: p.note,
            models: p.models,
            created_at: p.created_at,
            updated_at: p.updated_at,
        })
        .collect())
}

#[command]
pub fn llm_test_add_provider(mut provider: TestProvider) -> Result<(), String> {
    let mut items = load_providers();
    if provider.id.trim().is_empty() {
        provider.id = format!("tp_{}", now_iso());
    }
    if provider.protocol.trim().is_empty() {
        provider.protocol = "chat_completions".into();
    }
    provider.created_at = now_iso();
    provider.updated_at = now_iso();
    if items.iter().any(|p| p.id == provider.id) {
        return Err("供应商 ID 已存在".into());
    }
    items.push(provider);
    save_providers(&items)
}

#[command]
pub fn llm_test_update_provider(id: String, mut provider: TestProvider) -> Result<(), String> {
    let mut items = load_providers();
    let idx = items.iter().position(|p| p.id == id).ok_or("供应商不存在")?;
    if provider.api_key.trim().is_empty() {
        provider.api_key = items[idx].api_key.clone();
    }
    if provider.protocol.trim().is_empty() {
        provider.protocol = items[idx].protocol.clone();
    }
    provider.id = id;
    provider.created_at = items[idx].created_at.clone();
    provider.updated_at = now_iso();
    items[idx] = provider;
    save_providers(&items)
}

#[command]
pub fn llm_test_remove_provider(id: String) -> Result<(), String> {
    let mut items = load_providers();
    items.retain(|p| p.id != id);
    save_providers(&items)
}

#[command]
pub fn llm_test_list_protocols() -> Result<Vec<ProtocolConfig>, String> {
    let mut all = builtin_protocols();
    all.extend(load_custom_protocols());
    Ok(all)
}

#[command]
pub fn llm_test_save_protocol(mut protocol: ProtocolConfig) -> Result<(), String> {
    if protocol.id.trim().is_empty() {
        return Err("协议 ID 不能为空".into());
    }
    if protocol.name.trim().is_empty() {
        protocol.name = protocol.id.clone();
    }
    if protocol.category.trim().is_empty() {
        protocol.category = "text".into();
    }
    let mut items = load_custom_protocols();
    if let Some(idx) = items.iter().position(|p| p.id == protocol.id) {
        items[idx] = protocol;
    } else {
        items.push(protocol);
    }
    save_custom_protocols(&items)
}

#[command]
pub fn llm_test_remove_protocol(id: String) -> Result<(), String> {
    let mut items = load_custom_protocols();
    items.retain(|p| p.id != id);
    save_custom_protocols(&items)
}

#[command]
pub fn llm_test_save_models(id: String, models: Vec<TestModel>) -> Result<(), String> {
    let mut items = load_providers();
    let p = items.iter_mut().find(|p| p.id == id).ok_or("供应商不存在")?;
    p.models = models;
    p.updated_at = now_iso();
    save_providers(&items)
}

// ============================================================
// 命令：拉取模型
// ============================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    pub ok: bool,
    pub models: Vec<TestModel>,
    pub raw: String,
    pub error: Option<String>,
}

#[command]
pub async fn llm_test_fetch_models(provider_id: String, protocol_id: String) -> Result<FetchResult, String> {
    tokio::task::spawn_blocking(move || {
        let provider = provider_by_id(&provider_id)?;
        let protocol = resolve_protocol(&protocol_id).ok_or("协议不存在")?;
        let endpoint = protocol.endpoints.get("list").cloned().ok_or("该协议不支持拉取模型")?;
        let url = resolve_url(&provider.base_url, &endpoint.path, "", "");
        log(&format!(
            "FETCH_MODELS start provider={} protocol={} url={}",
            provider.name, protocol.id, url
        ));
        let outcome = match send_request(&endpoint.method, &url, &endpoint.headers, &provider.api_key, None) {
            Ok(o) => o,
            Err(e) => {
                log(&format!("FETCH_MODELS transport error: {}", e));
                return Ok(FetchResult {
                    ok: false,
                    models: Vec::new(),
                    raw: String::new(),
                    error: Some(e),
                });
            }
        };
        if !(200..300).contains(&outcome.status) {
            let err_msg = format!("HTTP {}: {}", outcome.status, outcome.text.chars().take(300).collect::<String>());
            log(&format!(
                "FETCH_MODELS failed: {} | raw={}",
                err_msg,
                truncate_chars(&outcome.text, 2000)
            ));
            return Ok(FetchResult {
                ok: false,
                models: Vec::new(),
                raw: outcome.text,
                error: Some(err_msg),
            });
        }
        let raw = outcome.text.clone();
        let value = match parse_json_loose(&raw) {
            Ok(v) => v,
            Err(e) => {
                return Ok(FetchResult { ok: false, models: Vec::new(), raw, error: Some(e) });
            }
        };
        let ids = pick_all(&value, &protocol.parse.models);
        if ids.is_empty() {
            log(&format!(
                "FETCH_MODELS no models parsed (rule={:?}) raw={}",
                protocol.parse.models,
                truncate_chars(&raw, 1500)
            ));
            return Ok(FetchResult {
                ok: false,
                models: Vec::new(),
                raw,
                error: Some("未按协议解析出模型列表，请检查解析规则".into()),
            });
        }
        let models = ids
            .into_iter()
            .map(|raw_id| {
                let id = raw_id.strip_prefix("models/").unwrap_or(&raw_id).to_string();
                let kind = guess_model_kind(&id).to_string();
                TestModel {
                    id,
                    kind,
                    fetched_at: now_iso(),
                    name: String::new(),
                }
            })
            .collect();
        Ok(FetchResult { ok: true, models, raw, error: None })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn guess_model_kind(id: &str) -> &'static str {
    let low = id.to_ascii_lowercase();
    if low.contains("embedding") || low.contains("bge-") || low.contains("text-embed") || low.contains("e5-") {
        "embedding"
    } else if low.contains("tts") || low.contains("whisper") || low.contains("speech") || low.contains("audio") || low.contains("voice") {
        "audio"
    } else if low.contains("dall-e") || low.contains("flux") || low.contains("stable-diffusion") || low.contains("sdxl") || low.contains("image") || low.contains("imagen") {
        "image"
    } else if low.contains("veo") || low.contains("kling") || low.contains("sora") || low.contains("video") || low.contains("runway") || low.contains("wan2") {
        "video"
    } else {
        "text"
    }
}

// ============================================================
// 命令：解析预览
// ============================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsePreview {
    pub ok: bool,
    pub fields: HashMap<String, String>,
    pub error: Option<String>,
}

#[command]
pub fn llm_test_preview_parse(sample: String, rules: ParseRules) -> Result<ParsePreview, String> {
    let value = match parse_json_loose(&sample) {
        Ok(v) => v,
        Err(e) => {
            return Ok(ParsePreview { ok: false, fields: HashMap::new(), error: Some(e) });
        }
    };
    let mut fields = HashMap::new();
    let mapping = [
        ("content", &rules.content),
        ("reasoning", &rules.reasoning),
        ("delta", &rules.delta),
        ("inputTokens", &rules.input_tokens),
        ("outputTokens", &rules.output_tokens),
        ("models", &rules.models),
        ("imageUrls", &rules.image_urls),
        ("audioUrl", &rules.audio_url),
        ("vectors", &rules.vectors),
        ("taskId", &rules.task_id),
        ("status", &rules.status),
        ("progress", &rules.progress),
        ("resultUrl", &rules.result_url),
    ];
    for (name, path) in mapping {
        let vals = pick_all(&value, path);
        if !vals.is_empty() {
            let joined = if vals.len() == 1 { vals[0].clone() } else { format!("[{}] {}", vals.len(), vals.join(", ")) };
            fields.insert(name.to_string(), joined.chars().take(400).collect());
        }
    }
    let empty = fields.is_empty();
    Ok(ParsePreview {
        ok: !empty,
        fields,
        error: if empty { Some("未解析出任何字段".into()) } else { None },
    })
}

fn resolve_endpoint(protocol: &ProtocolConfig, args: &RunArgs) -> Result<Endpoint, String> {
    let key_name = if args.kind == "text" && args.body.contains("\"stream\"") {
        "text_stream"
    } else {
        args.kind.as_str()
    };
    protocol
        .endpoints
        .get(key_name)
        .or_else(|| protocol.endpoints.get(args.kind.as_str()))
        .cloned()
        .ok_or_else(|| format!("协议 {} 不支持类型 {}", protocol.name, args.kind))
}

#[command]
pub fn llm_test_preview_request(args: RunArgs) -> Result<RequestPreview, String> {
    let provider = provider_by_id(&args.provider_id)?;
    let protocol = resolve_protocol(&args.protocol_id).ok_or("协议不存在")?;
    let endpoint = resolve_endpoint(&protocol, &args)?;
    let url = resolve_endpoint_url(&provider.base_url, &endpoint.path, &args.endpoint_path, &args.model_id, "", !args.endpoint_path.trim().is_empty());
    let masked = mask_key(&provider.api_key);
    let headers = endpoint
        .headers
        .iter()
        .map(|pair| [pair[0].clone(), pair[1].replace("{api_key}", &masked)])
        .collect();
    Ok(RequestPreview {
        method: endpoint.method,
        url,
        headers,
    })
}

// ============================================================
// 命令：通用能力测试（非流式）
// ============================================================

#[command]
pub async fn llm_test_run(args: RunArgs) -> Result<RunResult, String> {
    tokio::task::spawn_blocking(move || run_blocking(args))
        .await
        .map_err(|e| e.to_string())?
}

fn run_blocking(args: RunArgs) -> Result<RunResult, String> {
    let started = Instant::now();
    let provider = provider_by_id(&args.provider_id)?;
    let protocol = resolve_protocol(&args.protocol_id).ok_or("协议不存在")?;
    let rules = merged_rules(&protocol, args.parse_overrides.clone());

    let endpoint = resolve_endpoint(&protocol, &args)?;
    let url = resolve_endpoint_url(&provider.base_url, &endpoint.path, &args.endpoint_path, &args.model_id, "", !args.endpoint_path.trim().is_empty());
    let raw_body = if args.body.trim().is_empty() { "{}".to_string() } else { args.body.clone() };
    log(&format!(
        "RUN start kind={} model={} protocol={} url={}",
        args.kind, args.model_id, protocol.id, url
    ));
    let outcome = send_request(&endpoint.method, &url, &endpoint.headers, &provider.api_key, Some(&raw_body))?;
    let latency = started.elapsed().as_millis() as u64;

    if !(200..300).contains(&outcome.status) {
        let err_msg = format!("HTTP {}: {}", outcome.status, outcome.text.chars().take(500).collect::<String>());
        log(&format!("RUN failed kind={} {}", args.kind, err_msg));
        return Ok(RunResult {
            ok: false,
            raw: outcome.text,
            error: Some(err_msg),
            latency_ms: latency,
            ..Default::default()
        });
    }

    // 二进制直出（音频/视频）
    if endpoint.binary || (!outcome.content_type.contains("json") && !outcome.content_type.is_empty()) {
        let ext = ext_from_content_type(&outcome.content_type, if args.kind == "audio" { "mp3" } else { "bin" });
        let meta = build_meta(&provider, &args.model_id, &args.kind, &args.body, "<binary>");
        let file = save_bytes_artifact(&args.kind, outcome.bytes.clone(), &ext, &meta);
        return Ok(RunResult {
            ok: true,
            text: format!("二进制产物已落盘（{} 字节）", outcome.bytes.len()),
            raw: format!("<binary {} bytes, content-type: {}>", outcome.bytes.len(), outcome.content_type),
            latency_ms: latency,
            files: file.into_iter().collect(),
            ..Default::default()
        });
    }

    let raw = outcome.text.clone();
    let value = match parse_json_loose(&raw) {
        Ok(v) => v,
        Err(_) => {
            return Ok(RunResult {
                ok: true,
                raw,
                parse_mismatch: true,
                error: Some("响应不是合法 JSON，已展示原始返回".into()),
                latency_ms: latency,
                ..Default::default()
            });
        }
    };

    let text = pick_first(&value, &rules.content).unwrap_or_default();
    let reasoning = pick_first(&value, &rules.reasoning).unwrap_or_default();
    let parse_mismatch = text.is_empty()
        && reasoning.is_empty()
        && args.kind == "text"
        && !rules.content.trim().is_empty();
    let usage = Usage {
        input_tokens: pick_first(&value, &rules.input_tokens).and_then(|s| s.parse().ok()),
        output_tokens: pick_first(&value, &rules.output_tokens).and_then(|s| s.parse().ok()),
    };

    let meta = build_meta(&provider, &args.model_id, &args.kind, &args.body, &raw);
    let mut files = Vec::new();

    if args.kind == "image" {
        let urls = pick_all(&value, &rules.image_urls);
        for u in &urls {
            if let Ok(f) = save_artifact_from_url("images", u, &meta, &provider) {
                files.push(f);
            }
        }
    } else if args.kind == "audio" {
        let urls = pick_all(&value, &rules.audio_url);
        for u in &urls {
            if let Ok(f) = save_artifact_from_url("audio", u, &meta, &provider) {
                files.push(f);
            }
        }
    } else if args.kind == "embedding" {
        let vecs = pick_all(&value, &rules.vectors);
        if !vecs.is_empty() {
            let meta_with_vec = serde_json::json!({
                "vectors": vecs,
                "base": meta,
            });
            if let Ok(f) = save_bytes_artifact(
                "embeddings",
                serde_json::to_string_pretty(&meta_with_vec).unwrap_or_default().into_bytes(),
                "json",
                &meta,
            ) {
                files.push(f);
            }
        }
    }

    Ok(RunResult {
        ok: true,
        text,
        reasoning,
        raw,
        parsed: Some(value),
        parse_mismatch,
        error: None,
        latency_ms: latency,
        usage,
        files,
        chunks: Vec::new(),
        task_id: String::new(),
        status: String::new(),
        progress: None,
    })
}

// ============================================================
// 命令：文本流式
// ============================================================

#[command]
pub async fn llm_test_stream_text(args: RunArgs, channel: Channel<TextStreamEvent>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let provider = match provider_by_id(&args.provider_id) {
            Ok(p) => p,
            Err(e) => {
                let _ = channel.send(TextStreamEvent::Error { error: e });
                return;
            }
        };
        let protocol = match resolve_protocol(&args.protocol_id) {
            Some(p) => p,
            None => {
                let _ = channel.send(TextStreamEvent::Error { error: "协议不存在".into() });
                return;
            }
        };
        let rules = merged_rules(&protocol, args.parse_overrides.clone());
        let endpoint = protocol
            .endpoints
            .get("text_stream")
            .or_else(|| protocol.endpoints.get("text"))
            .cloned()
            .unwrap_or_else(|| ep("POST", "/chat/completions", bearer()));
        let url = resolve_endpoint_url(&provider.base_url, &endpoint.path, &args.endpoint_path, &args.model_id, "", !args.endpoint_path.trim().is_empty());
        let body = if args.body.trim().is_empty() { "{}".to_string() } else { args.body.clone() };

        let masked_headers: Vec<String> = endpoint
            .headers
            .iter()
            .map(|p| format!("{}: {}", p[0], p[1].replace("{api_key}", &mask_key(&provider.api_key))))
            .collect();
        log(&format!(
            "STREAM start model={} protocol={} url={}\n  headers: {}\n  body: {}",
            args.model_id,
            protocol.id,
            url,
            masked_headers.join(" | "),
            truncate_chars(&body, 3000)
        ));
        let builder = HTTP.post(&url);
        let builder = apply_headers(builder, &endpoint.headers, &provider.api_key);
        let resp = match builder.body(body.clone()).send() {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("请求失败 [{}]: {}", url, e);
                log(&format!("STREAM error: {}", msg));
                let _ = channel.send(TextStreamEvent::Error { error: msg });
                return;
            }
        };
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let text = resp.text().unwrap_or_default();
            log(&format!("STREAM HTTP {} body={}", status, truncate_chars(&text, 1500)));
            let _ = channel.send(TextStreamEvent::Error {
                error: format!("HTTP {}: {}", status, text.chars().take(500).collect::<String>()),
            });
            return;
        }

        let reader = std::io::BufReader::new(resp);
        let mut answer = String::new();
        let mut reasoning = String::new();
        let mut chunks: Vec<String> = Vec::new();
        let mut idx = 0usize;

        for line_result in reader.lines() {
            let line = match line_result {
                Ok(l) => l,
                Err(_) => continue,
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            idx += 1;
            chunks.push(trimmed.to_string());
            let _ = channel.send(TextStreamEvent::Chunk {
                index: idx,
                raw: trimmed.to_string(),
            });
            let data = match trimmed.strip_prefix("data:") {
                Some(d) => d.trim(),
                None => continue,
            };
            if data == "[DONE]" {
                break;
            }
            if let Ok(value) = serde_json::from_str::<Value>(data) {
                let delta = pick_first(&value, &rules.delta).unwrap_or_default();
                let reasoning_delta = pick_first(&value, &rules.delta_reasoning).unwrap_or_default();
                if !delta.is_empty() || !reasoning_delta.is_empty() {
                    answer.push_str(&delta);
                    reasoning.push_str(&reasoning_delta);
                    let _ = channel.send(TextStreamEvent::Delta {
                        text: delta,
                        reasoning: reasoning_delta,
                    });
                }
            }
        }

        let latency = started.elapsed().as_millis() as u64;
        // 推理模型可能只返回 reasoning_content（如 max_tokens 被推理耗尽，finish_reason=length），
        // 解析到推理内容也说明协议匹配成功，不能按「未解析出正文」判定失败
        let parse_mismatch = answer.is_empty() && reasoning.is_empty();
        let meta = build_meta(&provider, &args.model_id, "text", &body, &chunks.join("\n"));
        let files = if parse_mismatch {
            save_bytes_artifact(
                "text",
                chunks.join("\n").into_bytes(),
                "txt",
                &meta,
            )
            .into_iter()
            .collect()
        } else {
            Vec::new()
        };

        let _ = channel.send(TextStreamEvent::Done {
            result: RunResult {
                ok: true,
                text: answer,
                reasoning,
                raw: chunks.join("\n"),
                parsed: None,
                parse_mismatch,
                error: if parse_mismatch { Some("流式未解析出正文，已展示原始数据".into()) } else { None },
                latency_ms: latency,
                usage: Usage::default(),
                files,
                chunks,
                task_id: String::new(),
                status: String::new(),
                progress: None,
            },
        });
    })
    .await
    .map_err(|e| e.to_string())
}

// ============================================================
// 命令：视频提交 / 轮询 / 取消
// ============================================================

static VIDEO_CANCEL: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoSubmitArgs {
    pub provider_id: String,
    pub protocol_id: String,
    pub model_id: String,
    pub body: String,
    pub endpoint_path: String,
    pub task_key: String,
    pub parse_overrides: Option<ParseRules>,
}

impl Default for VideoSubmitArgs {
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            protocol_id: "chat_completions".into(),
            model_id: String::new(),
            body: String::new(),
            endpoint_path: String::new(),
            task_key: String::new(),
            parse_overrides: None,
        }
    }
}

#[command]
pub async fn llm_test_video_submit(args: VideoSubmitArgs) -> Result<RunResult, String> {
    tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let provider = provider_by_id(&args.provider_id)?;
        let protocol = resolve_protocol(&args.protocol_id).ok_or("协议不存在")?;
        let rules = merged_rules(&protocol, args.parse_overrides.clone());
        let endpoint = protocol
            .endpoints
            .get("video")
            .cloned()
            .ok_or_else(|| "该协议不支持视频生成".to_string())?;
        let url = resolve_endpoint_url(&provider.base_url, &endpoint.path, &args.endpoint_path, &args.model_id, "", !args.endpoint_path.trim().is_empty());
        let body = if args.body.trim().is_empty() { "{}".into() } else { args.body.clone() };
        log(&format!(
            "VIDEO_SUBMIT start provider={} protocol={} model={} url={}",
            provider.name, protocol.id, args.model_id, url
        ));
        let outcome = match send_request(&endpoint.method, &url, &endpoint.headers, &provider.api_key, Some(&body)) {
            Ok(o) => o,
            Err(e) => {
                log(&format!("VIDEO_SUBMIT transport error: {}", e));
                return Ok(RunResult {
                    ok: false,
                    error: Some(e),
                    ..Default::default()
                });
            }
        };
        let latency = started.elapsed().as_millis() as u64;
        if !(200..300).contains(&outcome.status) {
            let err_msg = format!("HTTP {}: {}", outcome.status, truncate_chars(&outcome.text, 500));
            log(&format!("VIDEO_SUBMIT failed: {}", err_msg));
            return Ok(RunResult {
                ok: false,
                raw: outcome.text.clone(),
                error: Some(err_msg),
                latency_ms: latency,
                ..Default::default()
            });
        }
        let raw = outcome.text.clone();
        let value = parse_json_loose(&raw).ok();
        let task_id = value.as_ref().and_then(|v| pick_first(v, &rules.task_id)).unwrap_or_default();
        if task_id.trim().is_empty() {
            let biz = value
                .as_ref()
                .and_then(extract_business_error)
                .unwrap_or_default();
            let msg = if biz.is_empty() {
                "未从提交响应中解析到任务 ID，请检查协议的「任务 ID」解析规则（taskId）".to_string()
            } else {
                format!("提交被拒绝（HTTP {}，未生成任务）: {}", outcome.status, biz)
            };
            log(&format!(
                "VIDEO_SUBMIT failed: {} | taskId rule = {:?} | raw: {}",
                msg,
                rules.task_id,
                truncate_chars(&raw, 2000)
            ));
            return Ok(RunResult {
                ok: false,
                raw,
                parsed: value,
                latency_ms: latency,
                error: Some(msg),
                ..Default::default()
            });
        }
        log(&format!(
            "VIDEO_SUBMIT ok task_id={} latency={}ms raw={}",
            task_id,
            latency,
            truncate_chars(&raw, 1000)
        ));
        Ok(RunResult {
            ok: true,
            raw,
            parsed: value,
            latency_ms: latency,
            task_id,
            status: "submitted".into(),
            ..Default::default()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoPollArgs {
    pub provider_id: String,
    pub protocol_id: String,
    pub model_id: String,
    pub task_id: String,
    pub task_key: String,
    pub body: String,
    pub endpoint_path: String,
    pub endpoint_poll_path: String,
    pub interval_secs: u64,
    pub max_rounds: u32,
    pub parse_overrides: Option<ParseRules>,
}

impl Default for VideoPollArgs {
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            protocol_id: "chat_completions".into(),
            model_id: String::new(),
            task_id: String::new(),
            task_key: String::new(),
            body: String::new(),
            endpoint_path: String::new(),
            endpoint_poll_path: String::new(),
            interval_secs: 5,
            max_rounds: 60,
            parse_overrides: None,
        }
    }
}

#[command]
pub fn llm_test_video_cancel(task_key: String) -> Result<(), String> {
    if let Some(flag) = VIDEO_CANCEL.lock().unwrap().get(&task_key) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

/// 从任务响应里尽量提取失败原因/错误信息（兼容小马算力与 DashScope 结构）
fn extract_failure_detail(value: &Value) -> String {
    let paths = [
        "$.data.task_status_msg",
        "$.output.message",
        "$.output.code",
        "$.task.error.message",
        "$.task.error.code",
        "$.data[0].message",
        "$.details",
        "$.message",
        "$.msg",
        "$.error.message",
        "$.error.code",
        "$.error",
    ];
    let mut parts: Vec<String> = Vec::new();
    for p in paths {
        if let Some(s) = pick_first(value, p) {
            let t = s.trim().to_string();
            if !t.is_empty() && !parts.iter().any(|x| x == &t) {
                parts.push(t);
            }
        }
    }
    parts.join(" · ")
}

fn status_is_success(rules: &ParseRules, status: &str) -> bool {
    !rules.status_success.is_empty() && status.eq_ignore_ascii_case(&rules.status_success)
}

fn status_is_failed(rules: &ParseRules, status: &str) -> bool {
    rules
        .status_failed
        .split(|c| c == ',' || c == '|')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .any(|s| status.eq_ignore_ascii_case(s))
}

/// 轮询等待秒数：前 10 轮用基础间隔，之后每 10 轮 +基础间隔，最长 60 秒
fn poll_wait_secs(base: u64, completed_round: u32) -> u64 {
    let base = base.max(1);
    let next = completed_round + 1;
    let tier = ((next + 9) / 10).max(1);
    (base * tier as u64).min(60)
}

/// 任务进入终态（成功/失败）后的统一处理：写日志、下载产物、构造 RunResult
fn process_video_terminal(
    provider: &TestProvider,
    model_id: &str,
    rules: &ParseRules,
    request_body: &str,
    task_id: &str,
    status: &str,
    progress: Option<f64>,
    success: bool,
    value: Option<&Value>,
    raw: String,
) -> RunResult {
    let meta = build_meta(provider, model_id, "video", request_body, &raw);
    let mut files = Vec::new();
    let mut download_errors: Vec<String> = Vec::new();
    let urls = value
        .map(|v| pick_all(v, &rules.result_url))
        .unwrap_or_default();
    for u in &urls {
        match save_artifact_from_url("videos", u, &meta, provider) {
            Ok(f) => {
                log(&format!("VIDEO_RESULT artifact saved: {}", f.path));
                files.push(f);
            }
            Err(e) => {
                log(&format!("VIDEO_RESULT artifact download failed: {}", e));
                download_errors.push(e);
            }
        }
    }
    let detail = value.map(extract_failure_detail).unwrap_or_default();
    let mut final_ok = success;
    let mut final_err: Option<String> = None;
    if !success && status_is_failed(rules, status) {
        final_err = Some(if detail.is_empty() {
            format!("任务失败: {}", status)
        } else {
            format!("任务失败: {} · {}", status, detail)
        });
    } else if success && files.is_empty() {
        final_ok = false;
        let why = if !download_errors.is_empty() {
            format!("下载失败: {}", download_errors.join("; "))
        } else if urls.is_empty() {
            format!(
                "结果 URL 规则未解析到地址（规则: {}）{}",
                rules.result_url,
                if detail.is_empty() { String::new() } else { format!(" · {}", detail) }
            )
        } else {
            "未获取到有效的结果地址".to_string()
        };
        final_err = Some(format!("任务状态成功，但未下载到视频：{}", why));
    } else if !success {
        final_err = Some(if detail.is_empty() {
            format!("任务未成功: {}", status)
        } else {
            format!("任务未成功: {} · {}", status, detail)
        });
    } else if !download_errors.is_empty() {
        final_ok = false;
        final_err = Some(format!("视频下载失败: {}", download_errors.join("; ")));
    }
    log(&format!(
        "VIDEO_RESULT done task_id={} ok={} status={} files={} error={:?}",
        task_id, final_ok, status, files.len(), final_err
    ));
    RunResult {
        ok: final_ok,
        raw,
        parsed: value.cloned(),
        error: final_err,
        status: status.to_string(),
        progress,
        files,
        task_id: task_id.to_string(),
        ..Default::default()
    }
}

#[command]
pub async fn llm_test_video_poll(args: VideoPollArgs, channel: Channel<VideoStreamEvent>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let provider = match provider_by_id(&args.provider_id) {
            Ok(p) => p,
            Err(e) => {
                let _ = channel.send(VideoStreamEvent::Error { error: e });
                return;
            }
        };
        let protocol = match resolve_protocol(&args.protocol_id) {
            Some(p) => p,
            None => {
                let _ = channel.send(VideoStreamEvent::Error { error: "协议不存在".into() });
                return;
            }
        };
        let rules = merged_rules(&protocol, args.parse_overrides.clone());
        let endpoint = protocol
            .endpoints
            .get("video_poll")
            .or_else(|| protocol.endpoints.get("video"))
            .cloned()
            .unwrap_or_else(|| ep("GET", "/videos/{task_id}", bearer()));
        let strip_base_uri = !args.endpoint_path.trim().is_empty() || !args.endpoint_poll_path.trim().is_empty();
        let url = resolve_endpoint_url(
            &provider.base_url,
            &endpoint.path,
            &args.endpoint_poll_path,
            &args.model_id,
            &args.task_id,
            strip_base_uri,
        );
        let flag = Arc::new(AtomicBool::new(false));
        {
            let mut map = VIDEO_CANCEL.lock().unwrap();
            if let Some(old) = map.get(&args.task_key) {
                old.store(true, Ordering::SeqCst);
            }
            map.insert(args.task_key.clone(), flag.clone());
        }

        let mut last_raw = String::new();
        let mut last_status = String::new();
        let mut last_progress: Option<f64> = None;
        let mut final_result: Option<RunResult> = None;
        let mut error: Option<String> = None;
        let base_interval = args.interval_secs.max(1);
        let max_rounds = args.max_rounds.max(1);
        let mut consecutive_errors: u32 = 0;

        log(&format!(
            "VIDEO_POLL start task_id={} model={} protocol={} url={} base_interval={}s(每10轮递增一次，封顶60s) max_rounds={}",
            args.task_id, args.model_id, protocol.id, url, base_interval, max_rounds
        ));

        for round in 1..=max_rounds {
            if flag.load(Ordering::SeqCst) {
                error = Some("用户取消轮询".into());
                log("VIDEO_POLL cancelled by user");
                break;
            }
            let body_opt = if args.body.trim().is_empty() { None } else { Some(args.body.as_str()) };
            let outcome = match send_request(&endpoint.method, &url, &endpoint.headers, &provider.api_key, body_opt) {
                Ok(o) => o,
                Err(e) => {
                    consecutive_errors += 1;
                    last_raw = e.clone();
                    last_status = "REQUEST_ERROR".into();
                    log(&format!(
                        "VIDEO_POLL #{} transport error ({}/3): {}",
                        round, consecutive_errors, e
                    ));
                    let _ = channel.send(VideoStreamEvent::Round {
                        index: round as usize,
                        request: format!("{} {}", endpoint.method, url),
                        response: e.clone(),
                        status: "REQUEST_ERROR".into(),
                        progress: None,
                    });
                    if consecutive_errors >= 3 {
                        error = Some(format!("轮询连续 3 次请求失败: {}", e));
                        break;
                    }
                    let wait = poll_wait_secs(base_interval, round);
                    log(&format!("VIDEO_POLL wait {}s before next round", wait));
                    std::thread::sleep(Duration::from_secs(wait));
                    continue;
                }
            };
            last_raw = outcome.text.clone();
            if !(200..300).contains(&outcome.status) {
                consecutive_errors += 1;
                let http_status = format!("HTTP {}", outcome.status);
                last_status = http_status.clone();
                log(&format!(
                    "VIDEO_POLL #{} HTTP {} ({}/3): {}",
                    round,
                    outcome.status,
                    consecutive_errors,
                    truncate_chars(&outcome.text, 500)
                ));
                let _ = channel.send(VideoStreamEvent::Round {
                    index: round as usize,
                    request: format!("{} {}", endpoint.method, url),
                    response: outcome.text.clone(),
                    status: http_status.clone(),
                    progress: None,
                });
                // 4xx（除 408/429）通常是鉴权/参数/任务不存在，重试无意义，直接失败
                let fatal_4xx = (400..500).contains(&outcome.status)
                    && outcome.status != 408
                    && outcome.status != 429;
                if fatal_4xx || consecutive_errors >= 3 {
                    error = Some(format!(
                        "轮询失败 {}: {}",
                        http_status,
                        truncate_chars(&outcome.text, 500)
                    ));
                    break;
                }
                let wait = poll_wait_secs(base_interval, round);
                log(&format!("VIDEO_POLL wait {}s before next round", wait));
                std::thread::sleep(Duration::from_secs(wait));
                continue;
            }
            consecutive_errors = 0;
            let value = parse_json_loose(&outcome.text).ok();
            let status = value.as_ref().and_then(|v| pick_first(v, &rules.status)).unwrap_or_default();
            let progress = value
                .as_ref()
                .and_then(|v| pick_first(v, &rules.progress))
                .and_then(|s| s.parse::<f64>().ok());
            last_status = status.clone();
            last_progress = progress;
            if status.is_empty() {
                if let Some(biz) = value.as_ref().and_then(extract_business_error) {
                    error = Some(format!("轮询返回业务错误: {}", biz));
                    log(&format!("VIDEO_POLL #{} business error: {}", round, biz));
                    break;
                }
            }
            log(&format!(
                "VIDEO_POLL #{} status={} progress={:?} body={}",
                round,
                if status.is_empty() { "(未解析到状态)" } else { &status },
                progress,
                truncate_chars(&outcome.text, 2000)
            ));
            let req_display = format!("{} {}", endpoint.method, url);
            let _ = channel.send(VideoStreamEvent::Round {
                index: round as usize,
                request: req_display,
                response: outcome.text.clone(),
                status: status.clone(),
                progress,
            });

            let success = status_is_success(&rules, &status);
            let failed = status_is_failed(&rules, &status);
            if success || failed {
                final_result = Some(process_video_terminal(
                    &provider,
                    &args.model_id,
                    &rules,
                    &args.body,
                    &args.task_id,
                    &status,
                    progress,
                    success,
                    value.as_ref(),
                    outcome.text.clone(),
                ));
                break;
            }
            let wait = poll_wait_secs(base_interval, round);
            log(&format!("VIDEO_POLL wait {}s before next round", wait));
            std::thread::sleep(Duration::from_secs(wait));
        }

        {
            let mut map = VIDEO_CANCEL.lock().unwrap();
            map.remove(&args.task_key);
        }

        if let Some(result) = final_result {
            let _ = channel.send(VideoStreamEvent::Done { result });
        } else {
            let err_msg = error.unwrap_or_else(|| {
                format!(
                    "轮询 {} 轮后仍未完成（最后状态: {}，进度: {:?}），原始返回: {}",
                    max_rounds,
                    if last_status.is_empty() { "未知" } else { &last_status },
                    last_progress,
                    truncate_chars(&last_raw, 300)
                )
            });
            log(&format!("VIDEO_POLL error: {}", err_msg));
            let _ = channel.send(VideoStreamEvent::Error { error: err_msg });
        }
    })
    .await
    .map_err(|e| e.to_string())
}

// 手动轮询：按已有 task_id 查询一次；若已到终态则继续下载落盘
#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoCheckArgs {
    pub provider_id: String,
    pub protocol_id: String,
    pub model_id: String,
    pub task_id: String,
    pub body: String,
    pub endpoint_path: String,
    pub endpoint_poll_path: String,
    pub parse_overrides: Option<ParseRules>,
}

impl Default for VideoCheckArgs {
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            protocol_id: "chat_completions".into(),
            model_id: String::new(),
            task_id: String::new(),
            body: String::new(),
            endpoint_path: String::new(),
            endpoint_poll_path: String::new(),
            parse_overrides: None,
        }
    }
}

#[command]
pub async fn llm_test_video_check(args: VideoCheckArgs) -> Result<RunResult, String> {
    tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let provider = provider_by_id(&args.provider_id)?;
        let protocol = resolve_protocol(&args.protocol_id).ok_or("协议不存在")?;
        let rules = merged_rules(&protocol, args.parse_overrides.clone());
        let endpoint = protocol
            .endpoints
            .get("video_poll")
            .or_else(|| protocol.endpoints.get("video"))
            .cloned()
            .unwrap_or_else(|| ep("GET", "/videos/{task_id}", bearer()));
        let strip_base_uri = !args.endpoint_path.trim().is_empty() || !args.endpoint_poll_path.trim().is_empty();
        let url = resolve_endpoint_url(
            &provider.base_url,
            &endpoint.path,
            &args.endpoint_poll_path,
            &args.model_id,
            &args.task_id,
            strip_base_uri,
        );
        log(&format!(
            "VIDEO_CHECK start task_id={} model={} protocol={} url={}",
            args.task_id, args.model_id, protocol.id, url
        ));
        let body_opt = if args.body.trim().is_empty() { None } else { Some(args.body.as_str()) };
        let outcome = match send_request(&endpoint.method, &url, &endpoint.headers, &provider.api_key, body_opt) {
            Ok(o) => o,
            Err(e) => {
                log(&format!("VIDEO_CHECK transport error: {}", e));
                return Ok(RunResult {
                    ok: false,
                    error: Some(e),
                    latency_ms: started.elapsed().as_millis() as u64,
                    task_id: args.task_id,
                    ..Default::default()
                });
            }
        };
        let latency = started.elapsed().as_millis() as u64;
        if !(200..300).contains(&outcome.status) {
            let msg = format!("HTTP {}: {}", outcome.status, truncate_chars(&outcome.text, 500));
            log(&format!("VIDEO_CHECK failed: {}", msg));
            return Ok(RunResult {
                ok: false,
                raw: outcome.text,
                error: Some(msg),
                latency_ms: latency,
                task_id: args.task_id,
                ..Default::default()
            });
        }
        let raw = outcome.text.clone();
        let value = parse_json_loose(&raw).ok();
        let status = value.as_ref().and_then(|v| pick_first(v, &rules.status)).unwrap_or_default();
        let progress = value
            .as_ref()
            .and_then(|v| pick_first(v, &rules.progress))
            .and_then(|s| s.parse::<f64>().ok());
        log(&format!(
            "VIDEO_CHECK status={} progress={:?} body={}",
            if status.is_empty() { "(未解析到状态)" } else { &status },
            progress,
            truncate_chars(&raw, 2000)
        ));
        let success = status_is_success(&rules, &status);
        let failed = status_is_failed(&rules, &status);
        if success || failed {
            return Ok(process_video_terminal(
                &provider,
                &args.model_id,
                &rules,
                &args.body,
                &args.task_id,
                &status,
                progress,
                success,
                value.as_ref(),
                raw,
            ));
        }
        if status.is_empty() {
            if let Some(biz) = value.as_ref().and_then(extract_business_error) {
                return Ok(RunResult {
                    ok: false,
                    raw,
                    parsed: value,
                    error: Some(format!("轮询返回业务错误: {}", biz)),
                    latency_ms: latency,
                    task_id: args.task_id,
                    ..Default::default()
                });
            }
        }
        Ok(RunResult {
            ok: true,
            raw,
            parsed: value,
            status,
            progress,
            latency_ms: latency,
            task_id: args.task_id,
            ..Default::default()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ============================================================
// 命令：读取/打开后端日志
// ============================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogInfo {
    pub path: String,
    pub content: String,
    pub size: u64,
}

#[command]
pub fn llm_test_read_log(tail: Option<usize>) -> Result<LogInfo, String> {
    let path = log_file_path();
    if !path.exists() {
        return Ok(LogInfo {
            path: path.to_string_lossy().to_string(),
            content: String::new(),
            size: 0,
        });
    }
    let text = fs::read_to_string(&path).unwrap_or_default();
    let n = tail.unwrap_or(400).max(1);
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(n);
    Ok(LogInfo {
        path: path.to_string_lossy().to_string(),
        content: lines[start..].join("\n"),
        size: text.len() as u64,
    })
}

#[command]
pub fn llm_test_open_log_dir() -> Result<(), String> {
    let dir = log_dir();
    let _ = fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ============================================================
// 命令：打开目录
// ============================================================

#[command]
pub fn llm_test_open_artifact_dir(kind: Option<String>) -> Result<(), String> {
    let path = match kind {
        Some(k) if !k.trim().is_empty() => artifact_root().join(safe_filename(&k)),
        _ => artifact_root(),
    };
    let _ = fs::create_dir_all(&path);
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{base_origin, resolve_artifact_url, resolve_endpoint_url, same_host};

    #[test]
    fn base_origin_strips_uri() {
        assert_eq!(base_origin("https://api.example.com/v1/"), "https://api.example.com");
        assert_eq!(base_origin("https://api.example.com:8443/api/v1?x=1#f"), "https://api.example.com:8443");
        assert_eq!(base_origin("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080");
    }

    #[test]
    fn override_path_joins_host_only() {
        assert_eq!(
            resolve_endpoint_url("https://api.example.com/v1", "/chat/completions", "/v1/chat/completions", "gpt-4", "", true),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url("https://dashscope.aliyuncs.com/api/v1", "/videos", "/api/v1/tasks/t-1", "wan", "t-1", true),
            "https://dashscope.aliyuncs.com/api/v1/tasks/t-1"
        );
        assert_eq!(
            resolve_endpoint_url("https://api.beijing.klingai.com/v1", "/videos", "/text-to-video/kling-3.0", "k", "t-1", true),
            "https://api.beijing.klingai.com/text-to-video/kling-3.0"
        );
        assert_eq!(
            resolve_endpoint_url("https://api.example.com/v1", "/chat/completions", "", "gpt-4", "", false),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url("https://api.example.com/v1", "/videos/{task_id}", "", "m", "t-9", false),
            "https://api.example.com/v1/videos/t-9"
        );
        // 只填下发路径覆盖、轮询用默认路径时仍只拼 Host，避免 /v1 叠加
        assert_eq!(
            resolve_endpoint_url("https://api.example.com/v1", "/videos/{task_id}", "", "m", "t-9", true),
            "https://api.example.com/videos/t-9"
        );
        assert_eq!(
            resolve_endpoint_url("https://api.example.com/v1", "/videos", "https://other.example.org/x", "m", "", true),
            "https://other.example.org/x"
        );
    }

    #[test]
    fn submit_and_poll_overrides_are_independent() {
        let base = "http://hznspacetoken1.ylinkf.com/v1";
        assert_eq!(
            resolve_endpoint_url(base, "/v2/video_generation", "/compat/v2/video_generation", "m", "", true),
            "http://hznspacetoken1.ylinkf.com/compat/v2/video_generation"
        );
        assert_eq!(
            resolve_endpoint_url(
                base,
                "/v2/query/video_generation/{task_id}",
                "/compat/v2/query/video_generation/{task_id}",
                "m",
                "task_KGJ4gJBetsgs8eYbxGptgcwC1ma5RuNp",
                true
            ),
            "http://hznspacetoken1.ylinkf.com/compat/v2/query/video_generation/task_KGJ4gJBetsgs8eYbxGptgcwC1ma5RuNp"
        );
    }

    #[test]
    fn artifact_url_keeps_absolute_and_resolves_relative() {
        let base = "http://hznspacetoken1.ylinkf.com/v1";
        assert_eq!(
            resolve_artifact_url("http://hznspacetoken1.ylinkf.com/files/abc.mp4", base),
            "http://hznspacetoken1.ylinkf.com/files/abc.mp4"
        );
        assert_eq!(
            resolve_artifact_url("https://mediainf.cdn.minimax.cn/out.mp4?auth_key=x", base),
            "https://mediainf.cdn.minimax.cn/out.mp4?auth_key=x"
        );
        assert_eq!(
            resolve_artifact_url("/files/abc.mp4", base),
            "http://hznspacetoken1.ylinkf.com/files/abc.mp4"
        );
        assert_eq!(
            resolve_artifact_url("files/abc.mp4", base),
            "http://hznspacetoken1.ylinkf.com/files/abc.mp4"
        );
        assert!(same_host("http://hznspacetoken1.ylinkf.com/files/a.mp4", base));
        assert!(!same_host("https://mediainf.cdn.minimax.cn/out.mp4", base));
    }
}
