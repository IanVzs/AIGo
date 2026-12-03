// Copyright (c) 2026 IanVzs. All rights reserved.

use crate::ai::{self, ChatMessage};
use crate::commands::config::get_data_dir;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::command;
use tauri::ipc::Channel;

const SETTINGS_FILE: &str = "agent_settings.json";
const MAX_READ_BYTES: u64 = 256 * 1024;
const MAX_WRITE_BYTES: usize = 512 * 1024;
const MAX_COMMAND_OUTPUT_BYTES: usize = 96 * 1024;
const MAX_SKILL_BYTES: usize = 48 * 1024;
const MAX_LIST_ENTRIES: usize = 200;
const DEFAULT_COMMAND_TIMEOUT_SECS: u64 = 20;
const MCP_TIMEOUT_SECS: u64 = 30;
/// Agent 多轮工具循环里会反复 build_agent_messages；短 TTL 缓存避免每轮扫盘读 SKILL.md。
const SKILL_CACHE_TTL: Duration = Duration::from_secs(45);
/// 工具结果回喂时的标记，需与前端 formatToolResultForModel 保持一致，
/// 用于 Skill 匹配跳过工具结果、回退到真正的用户问题。
const TOOL_RESULT_MARKER: &str = "[AI Go 工具执行结果]";

static AGENT_CANCEL: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

struct SkillScanCache {
    dirs_key: String,
    skills: Vec<AgentSkillInfo>,
    at: Instant,
}

struct SkillContextCache {
    dirs_key: String,
    query: String,
    context: String,
    at: Instant,
}

static SKILL_SCAN_CACHE: Lazy<Mutex<Option<SkillScanCache>>> = Lazy::new(|| Mutex::new(None));
static SKILL_CONTEXT_CACHE: Lazy<Mutex<Option<SkillContextCache>>> = Lazy::new(|| Mutex::new(None));

fn skill_dirs_key(dirs: &[String]) -> String {
    dirs.join("\n")
}

fn invalidate_skill_caches() {
    *SKILL_SCAN_CACHE.lock().unwrap() = None;
    *SKILL_CONTEXT_CACHE.lock().unwrap() = None;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentApprovalMode {
    AlwaysConfirm,
    ReadAutoWriteConfirm,
    SessionTrustFirst,
}

impl Default for AgentApprovalMode {
    fn default() -> Self {
        Self::ReadAutoWriteConfirm
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTrustRule {
    pub id: String,
    pub tool: String,
    pub pattern: String,
    #[serde(default)]
    pub cwd: Option<String>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMcpServerConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSettings {
    #[serde(default)]
    pub approval_mode: AgentApprovalMode,
    #[serde(default)]
    pub trusted_dirs: Vec<String>,
    #[serde(default)]
    pub permanent_trusts: Vec<AgentTrustRule>,
    #[serde(default)]
    pub skill_dirs: Vec<String>,
    #[serde(default)]
    pub mcp_servers: Vec<AgentMcpServerConfig>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSkillInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentMcpToolInfo {
    pub server_id: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentToolRequest {
    pub tool: String,
    #[serde(default)]
    pub args: Value,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentToolApproval {
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub remember: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentPolicyDecision {
    pub allowed: bool,
    pub needs_approval: bool,
    pub blocked: bool,
    pub risk_level: String,
    pub reason: String,
    pub summary: String,
    pub trust_key: String,
    /// 仅在 session_trust_first 模式为 true：前端的“本次信任”才会在本会话内自动放行同一目标。
    pub session_trust_allowed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentToolResult {
    pub ok: bool,
    pub output: String,
    pub error: Option<String>,
    pub truncated: bool,
    pub meta: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentReply {
    pub reply: String,
    pub profile_id: String,
    pub tool_request: Option<AgentToolRequest>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case")]
pub enum AgentStreamEvent {
    Start {
        profile_id: String,
    },
    Delta {
        text: String,
    },
    Reasoning {
        text: String,
    },
    ToolRequest {
        request: AgentToolRequest,
        decision: AgentPolicyDecision,
    },
}

fn settings_file() -> PathBuf {
    let dir = get_data_dir();
    if !dir.exists() {
        let _ = fs::create_dir_all(&dir);
    }
    dir.join(SETTINGS_FILE)
}

fn now_ts() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn default_settings() -> AgentSettings {
    let mut skill_dirs = Vec::new();
    if let Some(home) = dirs::home_dir() {
        for rel in [".cursor/skills", ".cursor/skills-cursor"] {
            let path = home.join(rel);
            if path.exists() {
                skill_dirs.push(path.to_string_lossy().to_string());
            }
        }
    }
    AgentSettings {
        approval_mode: AgentApprovalMode::default(),
        trusted_dirs: vec![workspace_root().to_string_lossy().to_string()],
        permanent_trusts: Vec::new(),
        skill_dirs,
        mcp_servers: Vec::new(),
    }
}

fn load_settings_inner() -> AgentSettings {
    let file = settings_file();
    if !file.exists() {
        return default_settings();
    }
    match fs::read_to_string(&file)
        .ok()
        .and_then(|s| serde_json::from_str::<AgentSettings>(&s).ok())
    {
        Some(mut settings) => {
            normalize_settings(&mut settings);
            settings
        }
        None => default_settings(),
    }
}

fn save_settings_inner(mut settings: AgentSettings) -> Result<AgentSettings, String> {
    normalize_settings(&mut settings);
    let json = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("序列化智能体设置失败: {}", e))?;
    fs::write(settings_file(), json).map_err(|e| format!("写入智能体设置失败: {}", e))?;
    invalidate_skill_caches();
    Ok(settings)
}

fn normalize_settings(settings: &mut AgentSettings) {
    let workspace = workspace_root().to_string_lossy().to_string();
    if !settings.trusted_dirs.iter().any(|d| d == &workspace) {
        settings.trusted_dirs.insert(0, workspace);
    }
    settings.trusted_dirs.sort();
    settings.trusted_dirs.dedup();
    settings.skill_dirs.sort();
    settings.skill_dirs.dedup();
    settings
        .permanent_trusts
        .retain(|r| !r.tool.trim().is_empty() && !r.pattern.trim().is_empty());
    settings
        .mcp_servers
        .retain(|s| !s.id.trim().is_empty() && !s.command.trim().is_empty());
}

#[command]
pub fn agent_get_settings() -> Result<AgentSettings, String> {
    Ok(load_settings_inner())
}

#[command]
pub fn agent_save_settings(settings: AgentSettings) -> Result<AgentSettings, String> {
    save_settings_inner(settings)
}

#[command]
pub fn agent_forget_trust(id: String) -> Result<AgentSettings, String> {
    let mut settings = load_settings_inner();
    settings.permanent_trusts.retain(|r| r.id != id);
    save_settings_inner(settings)
}

#[command]
pub fn agent_scan_skills() -> Result<Vec<AgentSkillInfo>, String> {
    // 设置页“刷新”需要看到磁盘上的最新 Skill，不能吃 TTL 缓存。
    invalidate_skill_caches();
    Ok(scan_skills(&load_settings_inner()))
}

#[command]
pub async fn agent_mcp_list_tools(server_id: String) -> Result<Vec<AgentMcpToolInfo>, String> {
    tokio::task::spawn_blocking(move || {
        let settings = load_settings_inner();
        let server = settings
            .mcp_servers
            .iter()
            .find(|s| s.id == server_id && s.enabled)
            .cloned()
            .ok_or_else(|| "MCP server 不存在或未启用".to_string())?;
        mcp_list_tools(&server)
    })
    .await
    .map_err(|e| format!("MCP tools/list 任务失败: {}", e))?
}

#[command]
pub fn agent_assess_tool_request(
    request: AgentToolRequest,
    _session_id: Option<String>,
) -> Result<AgentPolicyDecision, String> {
    assess_request(&request, &load_settings_inner())
}

#[command]
pub async fn agent_execute_tool(
    request: AgentToolRequest,
    approval: Option<AgentToolApproval>,
) -> Result<AgentToolResult, String> {
    tokio::task::spawn_blocking(move || execute_tool_checked(request, approval))
        .await
        .map_err(|e| format!("工具任务失败: {}", e))?
}

fn execute_tool_checked(
    request: AgentToolRequest,
    approval: Option<AgentToolApproval>,
) -> Result<AgentToolResult, String> {
    let mut settings = load_settings_inner();
    let decision = assess_request(&request, &settings)?;
    let approval = approval.unwrap_or(AgentToolApproval {
        approved: false,
        remember: false,
    });

    if decision.blocked {
        return Err(decision.reason);
    }
    if decision.needs_approval && !approval.approved {
        return Err("该工具调用需要用户确认".to_string());
    }

    let result = match request.tool.as_str() {
        "list_dir" => tool_list_dir(&request),
        "read_file" => tool_read_file(&request),
        "write_file" => tool_write_file(&request),
        "run_command" => tool_run_command(&request),
        "mcp_call" => tool_mcp_call(&request),
        _ => Err(format!("未知工具: {}", request.tool)),
    }?;

    if approval.approved && approval.remember && !decision.trust_key.is_empty() {
        let exists = settings
            .permanent_trusts
            .iter()
            .any(|r| r.tool == request.tool && r.pattern == decision.trust_key);
        if !exists {
            settings.permanent_trusts.push(AgentTrustRule {
                id: format!("trust_{}", now_ts()),
                tool: request.tool,
                pattern: decision.trust_key,
                cwd: string_arg(&request.args, "cwd"),
                created_at: now_ts(),
            });
            let _ = save_settings_inner(settings);
        }
    }

    Ok(result)
}

fn assess_request(
    request: &AgentToolRequest,
    settings: &AgentSettings,
) -> Result<AgentPolicyDecision, String> {
    let tool = request.tool.as_str();
    let summary = summarize_request(request);
    let trust_key = trust_key_for(request);
    let permanent = trust_matches(tool, &trust_key, settings);
    // “本次信任”只在 session_trust_first 模式下自动放行后续同目标调用；其余模式每次都需确认。
    let session_trust_allowed =
        matches!(settings.approval_mode, AgentApprovalMode::SessionTrustFirst);
    let mut decision = AgentPolicyDecision {
        allowed: false,
        needs_approval: true,
        blocked: false,
        risk_level: "high".to_string(),
        reason: "需要确认后执行".to_string(),
        summary,
        trust_key: trust_key.clone(),
        session_trust_allowed,
    };

    match tool {
        "list_dir" | "read_file" => {
            let path =
                string_arg(&request.args, "path").ok_or_else(|| "缺少 path 参数".to_string())?;
            ensure_path_allowed(&path, settings, false)?;
            decision.risk_level = "low".to_string();
            // 仅 always_confirm 模式要求读取前确认；永久信任始终放行。
            let confirm_reads = matches!(settings.approval_mode, AgentApprovalMode::AlwaysConfirm);
            decision.needs_approval = confirm_reads && !permanent;
            decision.allowed = !decision.needs_approval;
            decision.reason = if decision.allowed {
                "读取类工具已按当前策略允许".to_string()
            } else {
                "当前策略要求读取前确认".to_string()
            };
        }
        "write_file" => {
            let path =
                string_arg(&request.args, "path").ok_or_else(|| "缺少 path 参数".to_string())?;
            ensure_path_allowed(&path, settings, true)?;
            decision.risk_level = "high".to_string();
            decision.allowed = permanent;
            decision.needs_approval = !permanent;
            decision.reason = if permanent {
                "已匹配永久信任规则".to_string()
            } else {
                "写入文件需要用户确认".to_string()
            };
        }
        "run_command" => {
            let command = string_arg(&request.args, "command")
                .ok_or_else(|| "缺少 command 参数".to_string())?;
            // cwd 仅作进程工作目录：中性路径落到家目录，不再做可信目录拦截。
            // 可信目录只约束 list_dir / read_file / write_file。
            let _cwd = resolve_run_command_cwd(string_arg(&request.args, "cwd").as_deref())?;
            if let Some(reason) = blocked_command_reason(&command) {
                decision.blocked = true;
                decision.needs_approval = false;
                decision.reason = reason;
                return Ok(decision);
            }
            decision.risk_level = "high".to_string();
            decision.allowed = permanent;
            decision.needs_approval = !permanent;
            decision.reason = if permanent {
                "已匹配永久信任规则".to_string()
            } else {
                "执行命令需要用户确认".to_string()
            };
        }
        "mcp_call" => {
            let server_id = string_arg(&request.args, "server_id")
                .ok_or_else(|| "缺少 server_id 参数".to_string())?;
            let tool_name = string_arg(&request.args, "tool_name")
                .ok_or_else(|| "缺少 tool_name 参数".to_string())?;
            let server_exists = settings
                .mcp_servers
                .iter()
                .any(|s| s.id == server_id && s.enabled);
            if !server_exists {
                return Err("MCP server 不存在或未启用".to_string());
            }
            decision.risk_level = "high".to_string();
            decision.allowed = permanent;
            decision.needs_approval = !permanent;
            decision.reason = if permanent {
                "已匹配永久信任规则".to_string()
            } else {
                format!("调用 MCP 工具 {} 需要用户确认", tool_name)
            };
        }
        _ => return Err(format!("未知工具: {}", tool)),
    }

    Ok(decision)
}

fn trust_matches(tool: &str, trust_key: &str, settings: &AgentSettings) -> bool {
    settings
        .permanent_trusts
        .iter()
        .any(|r| r.tool == tool && r.pattern == trust_key)
}

fn string_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// 读取字符串参数但保留原样空白（不 trim、不丢空串）。用于 write_file 的 content：
/// 文件内容的首尾空白、末尾换行必须原样写入，不能像普通参数那样被裁剪。
fn raw_string_arg(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn usize_arg(args: &Value, key: &str, default: usize, max: usize) -> usize {
    args.get(key)
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(default)
        .min(max)
}

fn trust_key_for(request: &AgentToolRequest) -> String {
    match request.tool.as_str() {
        "run_command" => {
            let cwd = resolve_run_command_cwd(string_arg(&request.args, "cwd").as_deref())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| default_run_command_cwd().to_string_lossy().to_string());
            let command = string_arg(&request.args, "command").unwrap_or_default();
            format!("{}::{}", normalize_display_path(&cwd), command.trim())
        }
        "read_file" | "list_dir" | "write_file" => string_arg(&request.args, "path")
            .map(|p| normalize_display_path(&p))
            .unwrap_or_default(),
        "mcp_call" => {
            let server = string_arg(&request.args, "server_id").unwrap_or_default();
            let tool = string_arg(&request.args, "tool_name").unwrap_or_default();
            format!("{}::{}", server, tool)
        }
        _ => String::new(),
    }
}

fn summarize_request(request: &AgentToolRequest) -> String {
    match request.tool.as_str() {
        "list_dir" => format!(
            "列出目录 {}",
            string_arg(&request.args, "path").unwrap_or_default()
        ),
        "read_file" => format!(
            "读取文件 {}",
            string_arg(&request.args, "path").unwrap_or_default()
        ),
        "write_file" => format!(
            "写入文件 {}",
            string_arg(&request.args, "path").unwrap_or_default()
        ),
        "run_command" => format!(
            "执行命令 {}",
            string_arg(&request.args, "command").unwrap_or_default()
        ),
        "mcp_call" => format!(
            "调用 MCP 工具 {} / {}",
            string_arg(&request.args, "server_id").unwrap_or_default(),
            string_arg(&request.args, "tool_name").unwrap_or_default()
        ),
        other => format!("调用工具 {}", other),
    }
}

fn normalize_display_path(path: &str) -> String {
    PathBuf::from(path)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(path))
        .to_string_lossy()
        .to_string()
}

fn allowed_roots(settings: &AgentSettings) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = settings.trusted_dirs.iter().map(PathBuf::from).collect();
    roots.push(get_data_dir());
    roots
        .into_iter()
        .filter_map(|p| p.canonicalize().ok())
        .collect()
}

fn ensure_path_allowed(
    path: &str,
    settings: &AgentSettings,
    for_write: bool,
) -> Result<PathBuf, String> {
    let raw = PathBuf::from(path);
    let check_path = if raw.exists() {
        raw.canonicalize()
            .map_err(|e| format!("路径解析失败: {}", e))?
    } else if for_write {
        let parent = raw
            .parent()
            .ok_or_else(|| "写入路径缺少父目录".to_string())?;
        let parent = parent
            .canonicalize()
            .map_err(|e| format!("父目录不存在或不可访问: {}", e))?;
        let file_name = raw
            .file_name()
            .ok_or_else(|| "写入路径缺少文件名".to_string())?;
        parent.join(file_name)
    } else {
        return Err("路径不存在".to_string());
    };

    let roots = allowed_roots(settings);
    if roots.iter().any(|root| check_path.starts_with(root)) {
        Ok(check_path)
    } else {
        Err("路径不在可信目录内，请先到设置中添加可信目录".to_string())
    }
}

/// 命令默认工作目录：优先用户家目录，否则回退到 AI Go 工作区。
fn default_run_command_cwd() -> PathBuf {
    if let Some(home) = dirs::home_dir().filter(|p| p.is_dir()) {
        return home;
    }
    let workspace = workspace_root();
    if workspace.is_dir() {
        return workspace;
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// 模型常把「无所谓在哪跑」的命令挂到根目录或临时目录；这些不算有效项目 cwd。
fn is_neutral_run_cwd(path: &str) -> bool {
    let t = path.trim();
    if matches!(t, "/" | "/tmp" | "/var/tmp" | "/private/tmp" | "." | "./") {
        return true;
    }
    // Windows 盘符根（C:\、D:/、C: …）同属中性路径
    #[cfg(windows)]
    {
        let lower = t.to_lowercase();
        let b = lower.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            if lower[2..].trim_matches(['\\', '/']).is_empty() {
                return true;
            }
        }
    }
    false
}

/// 解析 `run_command` 的 cwd。
///
/// 可信目录只约束文件工具；命令 cwd 规则：
/// 1. 未指定、无效、或中性路径（`/`、`/tmp` 等）→ 落到家目录；
/// 2. 指定了存在的目录 → 直接使用（不再因「不在可信目录」而拒绝整条命令）。
fn resolve_run_command_cwd(requested: Option<&str>) -> Result<PathBuf, String> {
    let fallback = default_run_command_cwd()
        .canonicalize()
        .unwrap_or_else(|_| default_run_command_cwd());
    if !fallback.is_dir() {
        return Err("无法确定可用的命令工作目录".to_string());
    }

    let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(fallback);
    };
    if is_neutral_run_cwd(raw) {
        return Ok(fallback);
    }

    let candidate = PathBuf::from(raw);
    if !candidate.is_dir() {
        return Ok(fallback);
    }
    let resolved = candidate
        .canonicalize()
        .unwrap_or_else(|_| fallback.clone());
    // 系统临时目录（自定义 $TMPDIR、%TEMP% …）在任何平台都算中性路径
    let sys_temp = std::env::temp_dir();
    let sys_temp = sys_temp.canonicalize().unwrap_or(sys_temp);
    if resolved == sys_temp {
        return Ok(fallback);
    }
    Ok(resolved)
}

fn tool_list_dir(request: &AgentToolRequest) -> Result<AgentToolResult, String> {
    let settings = load_settings_inner();
    let path = string_arg(&request.args, "path").ok_or_else(|| "缺少 path 参数".to_string())?;
    let path = ensure_path_allowed(&path, &settings, false)?;
    if !path.is_dir() {
        return Err("目标不是目录".to_string());
    }

    let mut lines = Vec::new();
    let mut total = 0usize;
    for entry in fs::read_dir(&path).map_err(|e| format!("读取目录失败: {}", e))? {
        let entry = entry.map_err(|e| format!("读取目录项失败: {}", e))?;
        total += 1;
        if lines.len() >= MAX_LIST_ENTRIES {
            continue;
        }
        let meta = entry.metadata().ok();
        let kind = if meta.as_ref().map(|m| m.is_dir()).unwrap_or(false) {
            "dir"
        } else {
            "file"
        };
        let size = meta.map(|m| m.len()).unwrap_or(0);
        lines.push(format!(
            "{}\t{}\t{}",
            kind,
            size,
            entry.file_name().to_string_lossy()
        ));
    }

    Ok(AgentToolResult {
        ok: true,
        output: lines.join("\n"),
        error: None,
        truncated: total > lines.len(),
        meta: serde_json::json!({ "path": path, "entries": lines.len(), "total_seen": total }),
    })
}

fn tool_read_file(request: &AgentToolRequest) -> Result<AgentToolResult, String> {
    let settings = load_settings_inner();
    let path = string_arg(&request.args, "path").ok_or_else(|| "缺少 path 参数".to_string())?;
    let path = ensure_path_allowed(&path, &settings, false)?;
    if !path.is_file() {
        return Err("目标不是文件".to_string());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("读取文件信息失败: {}", e))?;
    let limit = usize_arg(
        &request.args,
        "max_bytes",
        MAX_READ_BYTES as usize,
        MAX_READ_BYTES as usize,
    );
    let mut file = fs::File::open(&path).map_err(|e| format!("打开文件失败: {}", e))?;
    let mut buf = Vec::new();
    std::io::Read::by_ref(&mut file)
        .take(limit as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取文件失败: {}", e))?;

    if buf.iter().any(|b| *b == 0) {
        return Err("文件看起来是二进制内容，暂不读取".to_string());
    }

    let output = String::from_utf8_lossy(&buf).to_string();
    Ok(AgentToolResult {
        ok: true,
        output,
        error: None,
        truncated: meta.len() > buf.len() as u64,
        meta: serde_json::json!({ "path": path, "size": meta.len(), "read_bytes": buf.len() }),
    })
}

fn tool_write_file(request: &AgentToolRequest) -> Result<AgentToolResult, String> {
    let settings = load_settings_inner();
    let path = string_arg(&request.args, "path").ok_or_else(|| "缺少 path 参数".to_string())?;
    let content = raw_string_arg(&request.args, "content");
    if content.len() > MAX_WRITE_BYTES {
        return Err(format!("写入内容超过 {} bytes 限制", MAX_WRITE_BYTES));
    }
    let path = ensure_path_allowed(&path, &settings, true)?;
    let existed = path.exists();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
    }
    fs::write(&path, content.as_bytes()).map_err(|e| format!("写入文件失败: {}", e))?;
    Ok(AgentToolResult {
        ok: true,
        output: format!(
            "已写入 {} bytes 到 {}",
            content.len(),
            path.to_string_lossy()
        ),
        error: None,
        truncated: false,
        meta: serde_json::json!({ "path": path, "bytes": content.len(), "overwrote": existed }),
    })
}

// ============================================================================
// 跨平台子进程构造（run_command 与 MCP server 共用）
// ============================================================================

/// 子进程环境白名单。
///
/// 直接 `env_clear()` 后只回填 PATH/HOME/LANG 三个变量在 Windows 上行不通：
/// node/npm 系工具缺 `SYSTEMROOT`/`TEMP`/`USERPROFILE` 会直接启动失败；且
/// MCP server 常需联网，代理与 CA 证书变量也被清掉了。折中：白名单保留
/// 运行必需与联网常用的变量，其余丢弃，维持最小暴露面。
fn sanitized_child_env() -> Vec<(String, String)> {
    const EXACT_KEYS: &[&str] = &[
        // 通用
        "PATH", "LANG", "TERM",
        // Unix
        "HOME", "TMPDIR",
        // Windows（node/npm 系必需）
        "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "SYSTEMDRIVE",
        "COMSPEC", "TEMP", "TMP", "PATHEXT", "APPDATA", "LOCALAPPDATA",
        "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
        "USERNAME", "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS",
        "OS", "PROCESSOR_ARCHITECTURE",
        // 联网（MCP server / 代理 / 自定义 CA）
        "SSL_CERT_FILE", "SSL_CERT_DIR",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy",
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
    ];
    const PREFIX_KEYS: &[&str] = &["LC_", "XDG_"];
    std::env::vars()
        .filter(|(k, _)| {
            EXACT_KEYS.iter().any(|e| k.eq_ignore_ascii_case(e))
                || PREFIX_KEYS.iter().any(|p| k.starts_with(p))
        })
        .collect()
}

/// 构造跨平台子进程命令。
///
/// Windows 的 CreateProcess 只解析 `.exe`：`npx`/`uvx` 这类实为 `.cmd` 脚本
/// 的命令直接 spawn 会得到 ENOENT。这里在 Windows 上按 PATHEXT 显式解析，
/// 命中 `.cmd`/`.bat` 时包一层 `cmd /C`。其他平台原样返回。
fn build_child_command(program: &str, args: &[String]) -> Command {
    #[cfg(windows)]
    {
        if let Some(resolved) = resolve_windows_program(program) {
            let lower = resolved.to_lowercase();
            if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                let mut c = Command::new("cmd");
                c.arg("/C").arg(resolved).args(args);
                return c;
            }
            let mut c = Command::new(resolved);
            c.args(args);
            return c;
        }
        // 解析不到（或调用方显式给了路径/扩展名）：按原样构造，让 spawn 报出原始错误。
    }
    let mut c = Command::new(program);
    c.args(args);
    c
}

/// 在 PATH 里按 PATHEXT 解析裸命令名；带路径分隔符或扩展名的输入不处理。
#[cfg(windows)]
fn resolve_windows_program(program: &str) -> Option<String> {
    if program.contains('\\') || program.contains('/') {
        return None;
    }
    if std::path::Path::new(program).extension().is_some() {
        return None;
    }
    let path_exts: Vec<String> = std::env::var("PATHEXT")
        .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string())
        .split(';')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let path_var = std::env::var("PATH").unwrap_or_default();
    for dir in path_var.split(';').filter(|s| !s.is_empty()) {
        for ext in &path_exts {
            let candidate = format!("{}\\{}{}", dir, program, ext);
            if std::path::Path::new(&candidate).is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn tool_run_command(request: &AgentToolRequest) -> Result<AgentToolResult, String> {
    let command =
        string_arg(&request.args, "command").ok_or_else(|| "缺少 command 参数".to_string())?;
    if let Some(reason) = blocked_command_reason(&command) {
        return Err(reason);
    }
    let requested_cwd = string_arg(&request.args, "cwd");
    let cwd = resolve_run_command_cwd(requested_cwd.as_deref())?;
    if !cwd.is_dir() {
        return Err("cwd 不是目录".to_string());
    }
    let timeout_secs = request
        .args
        .get("timeout_secs")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_COMMAND_TIMEOUT_SECS)
        .clamp(1, 120);
    let parts = split_command_line(&command)?;
    let (program, args) = parts.split_first().ok_or_else(|| "命令为空".to_string())?;

    let mut child = build_child_command(program, args)
        .current_dir(&cwd)
        .env_clear()
        .envs(sanitized_child_env())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动命令失败: {}", e))?;

    // 并发抽干 stdout/stderr：子进程写满管道缓冲（Linux 约 64KB）后会阻塞在 write，
    // 若主线程只在等待循环里 sleep 而不读管道，二者会互相死锁直到超时。用读取线程规避。
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut p) = stdout_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut p) = stderr_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = std::time::Instant::now() + Duration::from_secs(timeout_secs);
    let mut timed_out = false;
    let status = loop {
        match child
            .try_wait()
            .map_err(|e| format!("等待命令失败: {}", e))?
        {
            Some(status) => break status,
            None if std::time::Instant::now() >= deadline => {
                timed_out = true;
                let _ = child.kill();
                break child.wait().map_err(|e| format!("等待命令失败: {}", e))?;
            }
            None => std::thread::sleep(Duration::from_millis(80)),
        }
    };

    let stdout_buf = stdout_reader.join().unwrap_or_default();
    let stderr_buf = stderr_reader.join().unwrap_or_default();
    let mut stdout = String::from_utf8_lossy(&stdout_buf).to_string();
    let mut stderr = String::from_utf8_lossy(&stderr_buf).to_string();
    let truncated = truncate_string(&mut stdout, MAX_COMMAND_OUTPUT_BYTES)
        || truncate_string(&mut stderr, MAX_COMMAND_OUTPUT_BYTES / 2);
    let exit_code = status.code().unwrap_or(if timed_out { 124 } else { -1 });

    Ok(AgentToolResult {
        ok: status.success() && !timed_out,
        output: format!(
            "exit_code: {}\ntimed_out: {}\n\nstdout:\n{}\n\nstderr:\n{}",
            exit_code, timed_out, stdout, stderr
        ),
        error: if timed_out {
            Some("命令超时，已终止".to_string())
        } else if status.success() {
            None
        } else {
            Some(format!("命令退出码 {}", exit_code))
        },
        truncated,
        meta: serde_json::json!({
            "command": command,
            "cwd": cwd,
            "requested_cwd": requested_cwd,
            "exit_code": exit_code,
            "timed_out": timed_out
        }),
    })
}

fn tool_mcp_call(request: &AgentToolRequest) -> Result<AgentToolResult, String> {
    let settings = load_settings_inner();
    let server_id =
        string_arg(&request.args, "server_id").ok_or_else(|| "缺少 server_id 参数".to_string())?;
    let tool_name =
        string_arg(&request.args, "tool_name").ok_or_else(|| "缺少 tool_name 参数".to_string())?;
    let arguments = request
        .args
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let server = settings
        .mcp_servers
        .iter()
        .find(|s| s.id == server_id && s.enabled)
        .cloned()
        .ok_or_else(|| "MCP server 不存在或未启用".to_string())?;

    let result = mcp_call_tool(&server, &tool_name, arguments)?;
    Ok(AgentToolResult {
        ok: true,
        output: serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string()),
        error: None,
        truncated: false,
        meta: serde_json::json!({ "server_id": server.id, "tool_name": tool_name }),
    })
}

fn scan_skills(settings: &AgentSettings) -> Vec<AgentSkillInfo> {
    let dirs_key = skill_dirs_key(&settings.skill_dirs);
    if let Ok(guard) = SKILL_SCAN_CACHE.lock() {
        if let Some(cache) = guard.as_ref() {
            if cache.dirs_key == dirs_key && cache.at.elapsed() < SKILL_CACHE_TTL {
                return cache.skills.clone();
            }
        }
    }

    let mut out = Vec::new();
    for dir in &settings.skill_dirs {
        let root = PathBuf::from(dir);
        if !root.exists() || !root.is_dir() {
            continue;
        }
        collect_skills(&root, &mut out, 0);
        if out.len() >= 200 {
            break;
        }
    }

    if let Ok(mut guard) = SKILL_SCAN_CACHE.lock() {
        *guard = Some(SkillScanCache {
            dirs_key,
            skills: out.clone(),
            at: Instant::now(),
        });
    }
    out
}

fn collect_skills(dir: &Path, out: &mut Vec<AgentSkillInfo>, depth: usize) {
    if depth > 3 || out.len() >= 200 {
        return;
    }
    let skill_file = dir.join("SKILL.md");
    if skill_file.is_file() {
        if let Some(info) = read_skill_info(&skill_file) {
            out.push(info);
        }
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_skills(&path, out, depth + 1);
        }
    }
}

fn read_skill_info(path: &Path) -> Option<AgentSkillInfo> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    std::io::Read::by_ref(&mut file)
        .take(MAX_SKILL_BYTES as u64)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.iter().any(|b| *b == 0) {
        return None;
    }
    let content = String::from_utf8_lossy(&buf).to_string();
    let name = content
        .lines()
        .find_map(|line| line.trim().strip_prefix("# ").map(str::trim))
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| {
            path.parent()
                .and_then(Path::file_name)
                .map(|s| s.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| "Skill".to_string());
    let description = content
        .lines()
        .filter(|line| {
            let t = line.trim();
            !t.is_empty() && !t.starts_with('#') && !t.starts_with("---")
        })
        .take(3)
        .collect::<Vec<_>>()
        .join(" ");
    let id = path
        .parent()
        .unwrap_or(path)
        .to_string_lossy()
        .replace(['/', '\\', ' ', ':'], "_");
    Some(AgentSkillInfo {
        id,
        name,
        path: path.to_string_lossy().to_string(),
        description,
    })
}

/// 把查询切成匹配用 token：ASCII 字母数字词（≥3 字符）+ 非 ASCII 文字（CJK 等）的相邻二元组
/// （单字时退化为一元组）。CJK 没有空格分词，整段当一个词几乎匹配不到，逐字又噪声过大，
/// 二元组兼顾召回与精度。
fn match_tokens(text: &str) -> Vec<String> {
    fn flush_ascii(ascii: &mut String, tokens: &mut Vec<String>) {
        if ascii.chars().count() >= 3 {
            tokens.push(std::mem::take(ascii));
        } else {
            ascii.clear();
        }
    }
    fn flush_cjk(cjk: &mut Vec<char>, tokens: &mut Vec<String>) {
        match cjk.len() {
            0 => {}
            1 => tokens.push(cjk[0].to_string()),
            _ => {
                for pair in cjk.windows(2) {
                    tokens.push(pair.iter().collect());
                }
            }
        }
        cjk.clear();
    }

    let lower = text.to_lowercase();
    let mut tokens: Vec<String> = Vec::new();
    let mut ascii = String::new();
    let mut cjk: Vec<char> = Vec::new();
    for ch in lower.chars() {
        if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk, &mut tokens);
            ascii.push(ch);
        } else if ch.is_alphabetic() && !ch.is_ascii() {
            flush_ascii(&mut ascii, &mut tokens);
            cjk.push(ch);
        } else {
            flush_ascii(&mut ascii, &mut tokens);
            flush_cjk(&mut cjk, &mut tokens);
        }
    }
    flush_ascii(&mut ascii, &mut tokens);
    flush_cjk(&mut cjk, &mut tokens);

    tokens.sort();
    tokens.dedup();
    tokens
}

fn skill_context_for(messages: &[ChatMessage], settings: &AgentSettings) -> String {
    // 取最近一条“真正的用户问题”：跳过工具结果回喂消息，否则后续轮次会拿工具输出当查询。
    let query = messages
        .iter()
        .rev()
        .find(|m| m.role == "user" && !m.content.trim_start().starts_with(TOOL_RESULT_MARKER))
        .map(|m| m.content.clone())
        .unwrap_or_default();
    let query_tokens = match_tokens(&query);
    if query_tokens.is_empty() {
        return String::new();
    }

    let dirs_key = skill_dirs_key(&settings.skill_dirs);
    if let Ok(guard) = SKILL_CONTEXT_CACHE.lock() {
        if let Some(cache) = guard.as_ref() {
            if cache.dirs_key == dirs_key
                && cache.query == query
                && cache.at.elapsed() < SKILL_CACHE_TTL
            {
                return cache.context.clone();
            }
        }
    }

    let skills = scan_skills(settings);
    let mut scored: Vec<(usize, AgentSkillInfo)> = skills
        .into_iter()
        .map(|skill| {
            let hay = format!("{} {}", skill.name, skill.description).to_lowercase();
            let score = query_tokens
                .iter()
                .filter(|t| hay.contains(t.as_str()))
                .count();
            (score, skill)
        })
        .filter(|(score, _)| *score > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    let mut blocks = Vec::new();
    for (_, skill) in scored.into_iter().take(3) {
        if let Ok(content) = fs::read_to_string(&skill.path) {
            blocks.push(format!(
                "Skill: {}\nPath: {}\n{}",
                skill.name,
                skill.path,
                content.chars().take(6000).collect::<String>()
            ));
        }
    }
    let context = if blocks.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n以下是根据用户问题自动匹配到的本地 Skill，请遵守其中流程和约束：\n{}",
            blocks.join("\n\n---\n\n")
        )
    };

    if let Ok(mut guard) = SKILL_CONTEXT_CACHE.lock() {
        *guard = Some(SkillContextCache {
            dirs_key,
            query,
            context: context.clone(),
            at: Instant::now(),
        });
    }
    context
}

fn mcp_context_for(settings: &AgentSettings) -> String {
    let servers = settings
        .mcp_servers
        .iter()
        .filter(|s| s.enabled)
        .map(|s| {
            format!(
                "- id: {}, name: {}, command: {}",
                s.id,
                s.name,
                mcp_server_command_string(s)
            )
        })
        .collect::<Vec<_>>();
    if servers.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n已配置 MCP servers。需要调用 MCP 工具时，先使用 mcp_call，并填入 server_id 与 tool_name；如果不确定工具名，可说明需要用户到设置页刷新 tools。\n{}",
            servers.join("\n")
        )
    }
}

fn mcp_server_command_string(server: &AgentMcpServerConfig) -> String {
    std::iter::once(server.command.as_str())
        .chain(server.args.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ")
}

fn spawn_mcp_server(server: &AgentMcpServerConfig) -> Result<std::process::Child, String> {
    let command_line = mcp_server_command_string(server);
    if let Some(reason) = blocked_command_reason(&command_line) {
        return Err(reason);
    }
    let mut cmd = build_child_command(&server.command, &server.args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        .envs(sanitized_child_env())
        .envs(server.env.iter());
    if let Some(cwd) = server.cwd.as_deref().filter(|s| !s.trim().is_empty()) {
        cmd.current_dir(cwd);
    }
    cmd.spawn()
        .map_err(|e| format!("启动 MCP server 失败: {}", e))
}

fn mcp_initialize_messages(method: &str, params: Value) -> Vec<Value> {
    vec![
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "AI Go", "version": env!("CARGO_PKG_VERSION") }
            }
        }),
        serde_json::json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }),
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": method,
            "params": params
        }),
    ]
}

fn mcp_exchange(
    server: &AgentMcpServerConfig,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let mut child = spawn_mcp_server(server)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "MCP stdin 不可用".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "MCP stdout 不可用".to_string())?;
    // 收集 stderr：server 启动/握手失败时才有线索可回显，而不是只剩一句“响应超时”。
    let stderr_buf = Arc::new(Mutex::new(String::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let buf = stderr_buf.clone();
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            if let Ok(mut guard) = buf.lock() {
                *guard = s;
            }
        });
    }
    for msg in mcp_initialize_messages(method, params) {
        let line =
            serde_json::to_string(&msg).map_err(|e| format!("序列化 MCP 请求失败: {}", e))?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .map_err(|e| format!("写入 MCP 请求失败: {}", e))?;
    }
    drop(stdin);

    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            if value.get("id").and_then(Value::as_i64) == Some(2) {
                let _ = tx.send(value);
                return;
            }
        }
    });

    let response = rx.recv_timeout(Duration::from_secs(MCP_TIMEOUT_SECS));
    let _ = child.kill();
    let _ = child.wait();
    let response = response.map_err(|_| {
        let err = stderr_buf
            .lock()
            .ok()
            .map(|g| g.trim().to_string())
            .unwrap_or_default();
        if err.is_empty() {
            "MCP server 响应超时".to_string()
        } else {
            format!(
                "MCP server 响应超时；server stderr: {}",
                err.chars().take(2000).collect::<String>()
            )
        }
    })?;
    if let Some(error) = response.get("error") {
        return Err(format!("MCP error: {}", error));
    }
    Ok(response
        .get("result")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({})))
}

fn mcp_list_tools(server: &AgentMcpServerConfig) -> Result<Vec<AgentMcpToolInfo>, String> {
    let result = mcp_exchange(server, "tools/list", serde_json::json!({}))?;
    let tools = result
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(tools
        .into_iter()
        .filter_map(|tool| {
            let name = tool.get("name")?.as_str()?.to_string();
            Some(AgentMcpToolInfo {
                server_id: server.id.clone(),
                name,
                description: tool
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                input_schema: tool
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({})),
            })
        })
        .collect())
}

fn mcp_call_tool(
    server: &AgentMcpServerConfig,
    tool_name: &str,
    arguments: Value,
) -> Result<Value, String> {
    mcp_exchange(
        server,
        "tools/call",
        serde_json::json!({
            "name": tool_name,
            "arguments": arguments
        }),
    )
}

fn truncate_string(s: &mut String, max_bytes: usize) -> bool {
    if s.len() <= max_bytes {
        return false;
    }
    s.truncate(max_bytes);
    while !s.is_char_boundary(s.len()) {
        s.pop();
    }
    s.push_str("\n...[truncated]");
    true
}

fn split_command_line(command: &str) -> Result<Vec<String>, String> {
    if command
        .chars()
        .any(|c| matches!(c, '|' | '&' | ';' | '<' | '>' | '`'))
    {
        return Err("暂不支持 shell 管道、重定向或多命令；请拆成单个命令".to_string());
    }

    let mut args = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in command.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            if cfg!(windows) {
                // Windows 上 `\` 是路径分隔符，必须原样保留
                cur.push(ch);
            } else {
                escaped = true;
            }
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
        } else if ch.is_whitespace() {
            if !cur.is_empty() {
                args.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if quote.is_some() {
        return Err("命令引号未闭合".to_string());
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    Ok(args)
}

fn blocked_command_reason(command: &str) -> Option<String> {
    let lower = command.trim().to_lowercase();
    if lower.is_empty() {
        return Some("命令为空".to_string());
    }
    if lower.contains("rm -rf")
        || lower.contains("rm -fr")
        || lower.starts_with("sudo ")
        || lower == "sudo"
        || lower.starts_with("su ")
        || lower == "su"
        || lower.starts_with("mkfs")
        || lower.starts_with("dd ")
        || lower.starts_with("shutdown")
        || lower.starts_with("reboot")
        || lower.starts_with("poweroff")
        || lower.starts_with("kill -9")
        || lower.starts_with("pkill")
        // Windows / PowerShell 同类危险命令
        || lower.starts_with("rd /s")
        || lower.starts_with("rmdir /s")
        || lower.starts_with("del /s")
        || lower.starts_with("del /f")
        || lower.starts_with("erase /s")
        || lower.starts_with("format")
        || lower.starts_with("diskpart")
        || lower.starts_with("reg delete")
        || (lower.starts_with("remove-item") && lower.contains("recurse"))
    {
        return Some("命令命中高风险拦截规则，请手动在终端执行".to_string());
    }
    None
}

fn agent_tool_prompt() -> &'static str {
    r#"你在 AI Go 的本地智能体模式中工作。你可以请求本地工具，但不能假装已经执行。

可用工具：
- list_dir: {"path": "/absolute/path"}  （路径必须在可信目录内）
- read_file: {"path": "/absolute/path", "max_bytes": 262144}  （路径必须在可信目录内）
- write_file: {"path": "/absolute/path", "content": "..."}  （路径必须在可信目录内）
- run_command: {"command": "cargo check", "cwd": "/absolute/project", "timeout_secs": 20}
- mcp_call: {"server_id": "server-id", "tool_name": "toolName", "arguments": {"key": "value"}}

run_command 的 cwd：
- 与项目无关的系统命令（如 pgrep、which、uname）不要填 cwd，或省略该字段；后端会在用户家目录执行。
- 不要使用 "/"、"/tmp" 作为 cwd。
- 只有需要在某项目目录下跑构建/测试时，才把 cwd 设为该项目的绝对路径。

当你需要工具时，只输出一个 JSON 对象，不要加 markdown，不要加解释：
{"aigo_tool_call":{"tool":"read_file","args":{"path":"/absolute/path"},"reason":"为什么需要读取"}}

拿到工具结果后，继续正常回答用户。不要请求破坏性命令；命令应尽量是单个可执行程序加参数，不使用 shell 管道/重定向。"#
}

fn build_agent_messages(messages: Vec<ChatMessage>, system: Option<String>) -> Vec<ChatMessage> {
    let settings = load_settings_inner();
    let skill_context = skill_context_for(&messages, &settings);
    let mcp_context = mcp_context_for(&settings);
    let mut out = Vec::with_capacity(messages.len() + 1);
    let agent_prompt = format!("{}{}{}", agent_tool_prompt(), skill_context, mcp_context);
    let system = match system {
        Some(s) if !s.trim().is_empty() => format!("{}\n\n{}", s.trim(), agent_prompt),
        _ => agent_prompt,
    };
    out.push(ChatMessage {
        role: "system".to_string(),
        content: system,
    });
    out.extend(messages);
    out
}

fn parse_tool_request(reply: &str) -> Option<AgentToolRequest> {
    let trimmed = reply.trim();
    // 整段就是一个 JSON 对象时允许省略 aigo_tool_call 外层；从正文里提取的 JSON 必须带该外层，
    // 避免把模型“讲解工具用法”时写的示例 JSON 误判为真正的工具调用。
    let (candidates, require_wrapper) = if trimmed.starts_with('{') {
        (vec![trimmed.to_string()], false)
    } else {
        (extract_json_objects(trimmed), true)
    };

    for candidate in candidates {
        let Ok(value) = serde_json::from_str::<Value>(&candidate) else {
            continue;
        };
        let call = match value.get("aigo_tool_call") {
            Some(c) => c,
            None if require_wrapper => continue,
            None => &value,
        };
        let Some(tool) = call
            .get("tool")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
        else {
            continue;
        };
        let args = call
            .get("args")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let reason = call
            .get("reason")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        if matches!(
            tool.as_str(),
            "list_dir" | "read_file" | "write_file" | "run_command" | "mcp_call"
        ) {
            return Some(AgentToolRequest { tool, args, reason });
        }
    }
    None
}

fn extract_json_objects(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = None;
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;

    for (idx, ch) in text.char_indices() {
        if in_str {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        if ch == '"' {
            in_str = true;
        } else if ch == '{' {
            if depth == 0 {
                start = Some(idx);
            }
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                if let Some(s) = start.take() {
                    out.push(text[s..=idx].to_string());
                }
            }
        }
    }
    out
}

#[command]
pub async fn agent_run_turn(
    messages: Vec<ChatMessage>,
    system: Option<String>,
    profile: Option<String>,
    sid: String,
    channel: Channel<AgentStreamEvent>,
) -> Result<AgentReply, String> {
    let flag = Arc::new(AtomicBool::new(false));
    AGENT_CANCEL
        .lock()
        .unwrap()
        .insert(sid.clone(), flag.clone());
    let cleanup_sid = sid.clone();

    let result = tokio::task::spawn_blocking(move || {
        let msgs = build_agent_messages(messages, system);
        let mut on_update = |u: ai::StreamUpdate| {
            let ev = match u {
                ai::StreamUpdate::Start(profile_id) => AgentStreamEvent::Start { profile_id },
                ai::StreamUpdate::Delta(text) => AgentStreamEvent::Delta { text },
                ai::StreamUpdate::Reasoning(text) => AgentStreamEvent::Reasoning { text },
            };
            let _ = channel.send(ev);
        };
        let should_stop = || flag.load(Ordering::Relaxed);
        let (reply, profile_id) =
            ai::chat_stream(&msgs, profile.as_deref(), &mut on_update, &should_stop)
                .map_err(|e| e.to_string())?;
        let tool_request = parse_tool_request(&reply);
        if let Some(request) = tool_request.clone() {
            let settings = load_settings_inner();
            // 评估失败也要推送 ToolRequest，避免前端再绕一圈 assess，拖慢工具循环。
            let decision = match assess_request(&request, &settings) {
                Ok(d) => d,
                Err(e) => AgentPolicyDecision {
                    allowed: false,
                    needs_approval: false,
                    blocked: true,
                    risk_level: "high".to_string(),
                    reason: e,
                    summary: format!("工具 {}", request.tool),
                    trust_key: String::new(),
                    session_trust_allowed: false,
                },
            };
            let _ = channel.send(AgentStreamEvent::ToolRequest { request, decision });
        }
        Ok(AgentReply {
            reply,
            profile_id,
            tool_request,
        })
    })
    .await;

    AGENT_CANCEL.lock().unwrap().remove(&cleanup_sid);
    result.map_err(|e| e.to_string())?
}

#[command]
pub fn agent_stop_stream(sid: String) -> Result<(), String> {
    if let Some(flag) = AGENT_CANCEL.lock().unwrap().get(&sid) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tool_request_from_wrapped_json() {
        let reply = r#"{"aigo_tool_call":{"tool":"read_file","args":{"path":"/tmp/a.txt"},"reason":"need context"}}"#;
        let req = parse_tool_request(reply).expect("tool request");
        assert_eq!(req.tool, "read_file");
        assert_eq!(
            req.args.get("path").and_then(Value::as_str),
            Some("/tmp/a.txt")
        );
        assert_eq!(req.reason.as_deref(), Some("need context"));
    }

    #[test]
    fn parses_tool_request_from_text_with_json() {
        let reply = r#"I need this:
{"aigo_tool_call":{"tool":"run_command","args":{"command":"cargo check","cwd":"/tmp"}}}"#;
        let req = parse_tool_request(reply).expect("tool request");
        assert_eq!(req.tool, "run_command");
        assert_eq!(
            req.args.get("command").and_then(Value::as_str),
            Some("cargo check")
        );
    }

    #[test]
    fn parses_mcp_tool_request() {
        let reply = r#"{"aigo_tool_call":{"tool":"mcp_call","args":{"server_id":"github","tool_name":"list_issues","arguments":{"state":"open"}}}}"#;
        let req = parse_tool_request(reply).expect("mcp tool request");
        assert_eq!(req.tool, "mcp_call");
        assert_eq!(
            req.args.get("server_id").and_then(Value::as_str),
            Some("github")
        );
        assert_eq!(
            req.args.get("tool_name").and_then(Value::as_str),
            Some("list_issues")
        );
    }

    #[test]
    fn splits_quoted_command_line_without_shell_features() {
        let parts = split_command_line(r#"cargo test "agent tools" -- --nocapture"#).unwrap();
        assert_eq!(
            parts,
            vec!["cargo", "test", "agent tools", "--", "--nocapture"]
        );
        assert!(split_command_line("cargo check && rm file").is_err());
    }

    #[test]
    fn blocks_high_risk_commands() {
        assert!(blocked_command_reason("rm -rf /tmp/a").is_some());
        assert!(blocked_command_reason("sudo whoami").is_some());
        assert!(blocked_command_reason("cargo check").is_none());
    }

    #[test]
    fn resolves_neutral_run_cwd_to_home() {
        assert!(is_neutral_run_cwd("/"));
        assert!(is_neutral_run_cwd("/tmp"));
        assert!(!is_neutral_run_cwd("/home/ian/项目"));

        let home = default_run_command_cwd()
            .canonicalize()
            .unwrap_or_else(|_| default_run_command_cwd());
        let from_root = resolve_run_command_cwd(Some("/")).expect("cwd");
        let from_tmp = resolve_run_command_cwd(Some("/tmp")).expect("cwd");
        let omitted = resolve_run_command_cwd(None).expect("cwd");
        assert_eq!(from_root, home);
        assert_eq!(from_tmp, home);
        assert_eq!(omitted, home);
    }

    #[test]
    fn resolves_explicit_existing_run_cwd() {
        let workspace = workspace_root()
            .canonicalize()
            .unwrap_or_else(|_| workspace_root());
        let resolved =
            resolve_run_command_cwd(Some(workspace.to_str().expect("utf8"))).expect("cwd");
        assert_eq!(resolved, workspace);
    }

    #[test]
    fn raw_string_arg_preserves_whitespace() {
        let args = serde_json::json!({ "content": "  line1\nline2\n" });
        assert_eq!(raw_string_arg(&args, "content"), "  line1\nline2\n");
        assert_eq!(raw_string_arg(&args, "missing"), "");
    }

    #[test]
    fn match_tokens_handles_cjk_and_ascii() {
        let tokens = match_tokens("查一下 MyApp 数据库连接");
        // ASCII 词小写后整体成 token
        assert!(tokens.iter().any(|t| t == "myapp"));
        // CJK 走相邻二元组，能匹配到“数据库”里的片段
        assert!(tokens.iter().any(|t| t == "数据"));
        assert!(tokens.iter().any(|t| t == "据库"));
        // 不足 3 字符的 ASCII 片段被丢弃
        assert!(match_tokens("ab cd").is_empty());
    }

    #[test]
    fn ignores_example_tool_json_embedded_in_prose() {
        // 正文里讲解工具用法的裸 JSON 不应被当成调用
        let reply = r#"你可以这样用：{"tool":"run_command","args":{"command":"ls"}}，明白了吗？"#;
        assert!(parse_tool_request(reply).is_none());
        // 但带 aigo_tool_call 外层的仍然识别
        let real = r#"好的。{"aigo_tool_call":{"tool":"run_command","args":{"command":"ls"}}}"#;
        assert_eq!(parse_tool_request(real).map(|r| r.tool), Some("run_command".to_string()));
    }
}
