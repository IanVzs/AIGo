use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

use super::local_search::LocalSearchConfig;

static CONFIG_DIR: Lazy<Mutex<Option<PathBuf>>> = Lazy::new(|| Mutex::new(None));

// ============================================================================
// 数据目录安全性判定 —— 与 py-muti-scrcpy 的 automation/storage.py 保持算法一致
// ============================================================================
//
// 目录结构（XDG Base Directory 规范）：
//   ~/.config/ai-go/config.json     ← 书签（元设置），位置永远固定，永不迁移
//   ~/.local/share/ai-go/           ← 用户数据默认位置，可在设置里改
//
// 历史事故（py-muti-scrcpy 老版本）：老 rpm 里的迁移函数没做嵌套检查，用户
// 误选到 ~/.config/ 时 Python 的 rglob 惰性递归，一路遍历到自己的迁移产物，
// 最终把整个 ~/.config/ 递归 300 多层，把整个 KDE 桌面配置席卷进 py-muti-scrcpy
// 存储目录里。
//
// aigo 结构上不会犯同一个错——`fs::read_dir` 只读顶层不递归——但仍有两个真实
// 翻车路径：
//   1. 选到 ~/ / /tmp / 项目根目录时，顶层 .json 会被顺走（例如 package.json）
//   2. 选到源=目标 / 目标⊂源 时依赖 fs::copy 报错兜底，不够显式
//
// 因此加"四层防线"（与 py-muti-scrcpy 完全对齐）：
//   [层 1] 目标黑名单：系统根、~/、XDG 顶层、开发目录一律拒绝
//   [层 2] 源与目标嵌套：任何父子关系直接拒绝
//   [层 3] 源==目标：resolve 后相等直接 noop
//   [层 4] 分类识别：默认只搬"认识的"（顶层 .json/.jsonl），unknown 保留原地
// ============================================================================

/// 目录能否作为 aigo 的 data_dir。
///
/// - `Ok`：空目录 / 不存在（等下新建）/ 已识别为 aigo 目录
/// - `Risky`：非空且不像 aigo 目录（可能是别的 app 或用户自己的目录）
/// - `Forbidden`：系统级 / 用户级 / 开发项目根目录等敏感位置，一律拒绝
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DataDirSafety {
    Ok,
    Risky,
    Forbidden,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafetyCheck {
    pub level: DataDirSafety,
    pub message: String,
}

/// 尽量 canonicalize，失败时用父目录 canonicalize + 文件名兜底。
fn resolve_lenient(p: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(p) {
        return canonical;
    }
    if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
        if let Ok(canonical_parent) = fs::canonicalize(parent) {
            return canonical_parent.join(name);
        }
    }
    p.to_path_buf()
}

/// `child` 是否 `parent` 的子孙（含自身相等）。两侧建议先 resolve。
fn is_nested(child: &Path, parent: &Path) -> bool {
    child.starts_with(parent)
}

/// 系统级 / 用户级敏感目录集合。落到这些位置一律拒绝作为 data_dir。
fn forbidden_data_targets() -> Vec<PathBuf> {
    let mut set: Vec<PathBuf> = Vec::new();
    let push = |set: &mut Vec<PathBuf>, p: PathBuf| {
        if p.exists() {
            set.push(resolve_lenient(&p));
        } else {
            set.push(p);
        }
    };
    for p in [
        "/", "/tmp", "/etc", "/usr", "/var", "/opt", "/root",
        "/boot", "/dev", "/proc", "/sys", "/home",
    ] {
        push(&mut set, PathBuf::from(p));
    }
    // Windows：所有已存在盘符的根 + 系统目录
    #[cfg(windows)]
    {
        for letter in b'a'..=b'z' {
            let root = PathBuf::from(format!("{}:\\", letter as char));
            if root.exists() {
                push(&mut set, root);
            }
        }
        for key in ["WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
            if let Some(v) = std::env::var_os(key) {
                push(&mut set, PathBuf::from(v));
            }
        }
    }
    // macOS：系统目录
    #[cfg(target_os = "macos")]
    {
        for p in ["/Applications", "/System", "/Library", "/private/var", "/Users/Shared"] {
            push(&mut set, PathBuf::from(p));
        }
    }
    if let Some(home) = dirs::home_dir() {
        push(&mut set, home.clone());
        // 各平台家目录下的系统 / 用户数据目录
        #[cfg(not(windows))]
        for rel in [".config", ".local", ".local/share", ".local/state", ".cache"] {
            push(&mut set, home.join(rel));
        }
        #[cfg(windows)]
        for rel in ["AppData", "Documents", "Desktop", "Downloads", "OneDrive"] {
            push(&mut set, home.join(rel));
        }
        #[cfg(target_os = "macos")]
        for rel in ["Library", "Applications", "Documents", "Desktop", "Downloads"] {
            push(&mut set, home.join(rel));
        }
    }
    for env_key in ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"] {
        if let Ok(v) = std::env::var(env_key) {
            push(&mut set, PathBuf::from(v));
        }
    }
    set
}

/// 开发项目根目录的 marker——出现其中之一就拒绝作为 data_dir。
/// 灾难场景：用户在自己项目根点了"选择目录"，迁移会顺走 package.json /
/// tsconfig.json / Cargo.toml 直接拆项目。
const DEV_DIR_MARKERS: &[&str] = &[
    "package.json",
    ".git",
    "Cargo.toml",
    "pyproject.toml",
    "node_modules",
    "go.mod",
    "pom.xml",
];

fn is_dev_dir(p: &Path) -> bool {
    if !p.is_dir() {
        return false;
    }
    DEV_DIR_MARKERS.iter().any(|marker| p.join(marker).exists())
}

/// aigo 的"认识的"顶层文件：.json / .jsonl（不递归；子目录一律算 unknown）。
///
/// aigo 自己的写入 API 只写顶层 .json/.jsonl（history / fields / llm_* /
/// db_connections / api_test_data / redis_virtual_dbs / chat sessions），
/// 不建业务子目录；因此顶层目录出现都算"用户放进去的东西"。
fn is_known_data_file(name: &str) -> bool {
    !name.starts_with('.') && (name.ends_with(".json") || name.ends_with(".jsonl"))
}

/// 目录里是否已经有 aigo 自己的东西——用于放行"已是 aigo 目录"的场景。
fn looks_like_aigo_dir(root: &Path) -> bool {
    let Ok(entries) = fs::read_dir(root) else {
        return false;
    };
    for entry in entries.flatten() {
        if let Ok(ftype) = entry.file_type() {
            if !ftype.is_file() {
                continue;
            }
        }
        if let Some(name) = entry.file_name().to_str() {
            if is_known_data_file(name) {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub fn check_data_dir_safety(path: String) -> SafetyCheck {
    let raw = PathBuf::from(&path);
    let resolved = resolve_lenient(&raw);

    // 层 1a：系统/用户根级黑名单
    for forbidden in forbidden_data_targets() {
        if resolved == forbidden {
            let suggestion = resolved.join("ai-go");
            return SafetyCheck {
                level: DataDirSafety::Forbidden,
                message: format!(
                    "「{}」是系统 / 用户根级敏感目录，把它当 aigo 存储目录会跟其他 app 混在一起。请选一个专用子目录，例如 {}。",
                    resolved.display(),
                    suggestion.display()
                ),
            };
        }
    }

    // 层 1b：开发项目根目录
    if is_dev_dir(&resolved) {
        return SafetyCheck {
            level: DataDirSafety::Forbidden,
            message: format!(
                "「{}」看起来是开发项目目录（含 {} 之一）。在里面做迁移会顺走项目自己的 .json 文件（比如 package.json / tsconfig.json），直接把项目拆解，一律拒绝。",
                resolved.display(),
                DEV_DIR_MARKERS.join(" / ")
            ),
        };
    }

    if !resolved.exists() {
        return SafetyCheck {
            level: DataDirSafety::Ok,
            message: format!("目录 {} 不存在，将新建。", resolved.display()),
        };
    }

    if !resolved.is_dir() {
        return SafetyCheck {
            level: DataDirSafety::Forbidden,
            message: format!("「{}」不是目录。", resolved.display()),
        };
    }

    let non_hidden_entries: Vec<_> = fs::read_dir(&resolved)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_str()
                .map(|n| !n.starts_with('.'))
                .unwrap_or(false)
        })
        .collect();

    if non_hidden_entries.is_empty() {
        return SafetyCheck {
            level: DataDirSafety::Ok,
            message: format!("「{}」是空目录，可直接使用。", resolved.display()),
        };
    }

    if looks_like_aigo_dir(&resolved) {
        return SafetyCheck {
            level: DataDirSafety::Ok,
            message: format!("「{}」已是 aigo 目录。", resolved.display()),
        };
    }

    SafetyCheck {
        level: DataDirSafety::Risky,
        message: format!(
            "「{}」里有 {} 个不像 aigo 的东西，这些内容不会被迁移，也不会被删除，但请确认你选对了目录。",
            resolved.display(),
            non_hidden_entries.len()
        ),
    }
}

// ============================================================================
// 目录内容分类 + 迁移预览
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataEntry {
    pub name: String,
    /// "file" | "dir"
    pub kind: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MigrationPreview {
    pub old_dir: String,
    pub new_dir: String,
    pub safety: SafetyCheck,
    pub nesting_error: Option<String>,
    pub known: Vec<DataEntry>,
    pub known_total_size: u64,
    pub unknown: Vec<DataEntry>,
    pub unknown_total_size: u64,
    /// hidden：以 `.` 开头的顶层项（.DS_Store / .git 等）。**永远不会被迁移**，
    /// 单独列出仅供展示，与 py-muti-scrcpy 保持一致。
    pub hidden: Vec<DataEntry>,
}

/// 计算文件/目录的实际大小（目录递归累加）。
/// 只读操作，安全用于预览。
fn entry_size(p: &Path) -> u64 {
    let Ok(meta) = fs::metadata(p) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if meta.is_dir() {
        let mut total = 0u64;
        let mut stack = vec![p.to_path_buf()];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                let ep = entry.path();
                if let Ok(m) = fs::metadata(&ep) {
                    if m.is_file() {
                        total += m.len();
                    } else if m.is_dir() {
                        stack.push(ep);
                    }
                }
            }
        }
        return total;
    }
    0
}

/// 分类顶层内容（与 py-muti-scrcpy 的 `classify_config_entries` 对齐三档语义）：
///
/// - `known`：顶层 `.json` / `.jsonl` 文件
/// - `hidden`：以 `.` 开头（`.DS_Store` / `.git` 等），**迁移一律跳过**，仅展示
/// - `unknown`：其它一切（子目录 / 非 json 文件），默认不迁，用户勾选后才搬
fn classify_data_entries_impl(
    root: &Path,
) -> (Vec<DataEntry>, Vec<DataEntry>, Vec<DataEntry>) {
    let mut known = Vec::new();
    let mut unknown = Vec::new();
    let mut hidden = Vec::new();
    // 自定义的本地搜索索引目录若落在数据目录内的某个顶层目录下，
    // 该顶层目录必须随数据目录一起迁移（并与预览的 known 一致）。
    let active_search_index_top = active_local_search_top(root);
    let Ok(entries) = fs::read_dir(root) else {
        return (known, unknown, hidden);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = entry.file_name().to_str().map(|s| s.to_string()) else {
            continue;
        };
        let kind = if path.is_file() {
            "file"
        } else if path.is_dir() {
            "dir"
        } else {
            "other"
        };
        let size = entry_size(&path);
        let data_entry = DataEntry { name: name.clone(), kind: kind.to_string(), size };

        if name.starts_with('.') {
            hidden.push(data_entry);
        } else if kind == "file" && is_known_data_file(&name) {
            known.push(data_entry);
        } else if kind == "dir"
            && (name == "local_search"
                || active_search_index_top.as_deref() == Some(name.as_str()))
        {
            // 本地搜索索引目录（默认位置，或配置在旧数据目录内的自定义位置）：
            // 随配置存储目录一起迁移
            known.push(data_entry);
        } else {
            unknown.push(data_entry);
        }
    }
    (known, unknown, hidden)
}

/// 只读探测：本地搜索配置里的自定义索引目录是否位于 `root` 内且实际存在，
/// 返回它所在的顶层目录名（用于预览分类）。解析失败时按默认处理，
/// 真正的迁移前检查由 `inspect_local_search_migration` 严格拒绝。
fn active_local_search_top(root: &Path) -> Option<String> {
    let raw = fs::read_to_string(root.join("local_search_config.json")).ok()?;
    let cfg: LocalSearchConfig = serde_json::from_str(&raw).ok()?;
    let dir = cfg.index_dir.trim();
    if dir.is_empty() {
        return None;
    }
    let configured = PathBuf::from(dir);
    if !configured.is_absolute() {
        return None;
    }
    let idx = resolve_lenient(&configured);
    if !idx.is_dir() {
        return None;
    }
    let root_resolved = resolve_lenient(root);
    let rel = idx.strip_prefix(&root_resolved).ok()?;
    match rel.components().next()? {
        Component::Normal(name) => {
            let name = name.to_str()?;
            if name.starts_with('.') {
                None
            } else {
                Some(name.to_string())
            }
        }
        _ => None,
    }
}

/// 本地搜索随数据目录迁移的方案。
struct LocalSearchMigrationPlan {
    /// 索引目录在旧数据目录内时需要写回新目录配置文件的完整内容。
    rewritten_config: Option<String>,
    /// 改写后的索引目录相对新数据目录的路径。
    rewritten_index_rel: Option<PathBuf>,
}

/// 迁移前严格检查本地搜索配置与索引位置：
/// - 空配置：使用默认 `<数据目录>/local_search`，无需改写；
/// - 自定义索引在旧数据目录之外：原地保留，配置原样迁移；
/// - 自定义索引在旧数据目录之内：整个顶层目录随迁移搬走，并把配置里的
///   绝对路径改写为新数据目录下的对应位置；
/// - 无法安全映射的情况（配置损坏、索引=数据目录本身、隐藏在点目录内、
///   索引路径不是目录等）直接拒绝，调用方在改动任何文件前返回错误。
fn inspect_local_search_migration(
    old_root: &Path,
    new_root: &Path,
) -> Result<LocalSearchMigrationPlan, String> {
    let config_src = old_root.join("local_search_config.json");
    let mut cfg = LocalSearchConfig::default();
    match fs::read_to_string(&config_src) {
        Ok(raw) => {
            cfg = serde_json::from_str(&raw).map_err(|e| {
                format!(
                    "本地搜索配置文件 {} 无法解析（{}），为避免迁移后索引配置损坏，已拒绝迁移",
                    config_src.display(),
                    e
                )
            })?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            return Err(format!(
                "读取本地搜索配置文件 {} 失败（{}），已拒绝迁移",
                config_src.display(),
                e
            ));
        }
    }
    let raw_dir = cfg.index_dir.trim().to_string();
    if raw_dir.is_empty() {
        return Ok(LocalSearchMigrationPlan {
            rewritten_config: None,
            rewritten_index_rel: None,
        });
    }
    let configured = PathBuf::from(&raw_dir);
    if !configured.is_absolute() {
        // 非绝对路径按当前进程工作目录解析，与数据目录无关，原样保留。
        return Ok(LocalSearchMigrationPlan {
            rewritten_config: None,
            rewritten_index_rel: None,
        });
    }
    let idx = resolve_lenient(&configured);
    let old_resolved = resolve_lenient(old_root);
    if idx == old_resolved {
        return Err(
            "本地搜索索引目录就是数据目录本身，无法保证迁移完整性；请先在设置中把「本地搜索索引路径」改到独立目录或恢复默认后再迁移"
                .to_string(),
        );
    }
    let Ok(rel) = idx.strip_prefix(&old_resolved) else {
        // 索引在旧数据目录之外：配置里的绝对路径无需变化，目录原地保留。
        return Ok(LocalSearchMigrationPlan {
            rewritten_config: None,
            rewritten_index_rel: None,
        });
    };
    let Some(Component::Normal(top_os)) = rel.components().next() else {
        return Err("本地搜索索引目录路径无法解析，已拒绝迁移".to_string());
    };
    let Some(top_name) = top_os.to_str() else {
        return Err("本地搜索索引目录名不是 UTF-8，无法安全改写配置，已拒绝迁移".to_string());
    };
    if top_name.starts_with('.') {
        return Err(format!(
            "本地搜索索引目录位于隐藏目录 {} 内，隐藏项不参与数据迁移；请先在设置中把索引路径改到独立目录或恢复默认后再迁移",
            top_name
        ));
    }
    if idx.exists() && !idx.is_dir() {
        return Err(format!(
            "本地搜索索引路径 {} 不是目录，已拒绝迁移",
            idx.display()
        ));
    }
    let new_index_path = new_root.join(rel);
    let mut rewritten = cfg.clone();
    rewritten.index_dir = new_index_path.to_string_lossy().to_string();
    let content = serde_json::to_string_pretty(&rewritten)
        .map_err(|e| format!("序列化本地搜索索引配置失败: {}", e))?;
    Ok(LocalSearchMigrationPlan {
        rewritten_config: Some(content),
        rewritten_index_rel: Some(rel.to_path_buf()),
    })
}

#[tauri::command]
pub fn preview_data_migration(
    old_dir: String,
    new_dir: String,
) -> Result<MigrationPreview, String> {
    let old_path = PathBuf::from(&old_dir);
    let new_path = PathBuf::from(&new_dir);

    let safety = check_data_dir_safety(new_dir.clone());

    let mut nesting_error = None;
    if old_path.exists() {
        let old_resolved = resolve_lenient(&old_path);
        let new_resolved = resolve_lenient(&new_path);
        if old_resolved != new_resolved
            && (is_nested(&new_resolved, &old_resolved)
                || is_nested(&old_resolved, &new_resolved))
        {
            nesting_error = Some(format!(
                "源目录与目标目录存在嵌套关系，拒绝迁移以避免自我迁移 / 数据丢失：\n  源：{}\n  目标：{}",
                old_resolved.display(),
                new_resolved.display()
            ));
        }
    }

    let (known, unknown, hidden) = if old_path.is_dir() {
        classify_data_entries_impl(&old_path)
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };
    let known_total_size = known.iter().map(|e| e.size).sum();
    let unknown_total_size = unknown.iter().map(|e| e.size).sum();

    Ok(MigrationPreview {
        old_dir: old_path.to_string_lossy().to_string(),
        new_dir: new_path.to_string_lossy().to_string(),
        safety,
        nesting_error,
        known,
        known_total_size,
        unknown,
        unknown_total_size,
        hidden,
    })
}

fn get_app_config_file() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ai-go")
        .join("config.json")
}

pub fn get_data_dir() -> PathBuf {
    let config_dir = CONFIG_DIR.lock().unwrap();
    
    if let Some(dir) = config_dir.as_ref() {
        dir.clone()
    } else {
        let default_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ai-go");
        
        if !default_dir.exists() {
            let _ = fs::create_dir_all(&default_dir);
        }
        
        default_dir
    }
}

fn load_config_from_file() -> Option<PathBuf> {
    let config_file = get_app_config_file();
    
    if !config_file.exists() {
        return None;
    }
    
    match fs::read_to_string(&config_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(path_str) = json.get("dataDir").and_then(|v| v.as_str()) {
                        let path = PathBuf::from(path_str);
                        if path.exists() {
                            return Some(path);
                        }
                    }
                }
                Err(e) => {
                    println!("[CONFIG] 解析配置文件失败: {}", e);
                }
            }
        }
        Err(e) => {
            println!("[CONFIG] 读取配置文件失败: {}", e);
        }
    }
    
    None
}

fn save_config_to_file(data_dir: &PathBuf) -> Result<(), String> {
    let config_file = get_app_config_file();
    
    if let Some(parent) = config_file.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建配置目录失败: {}", e))?;
        }
    }
    
    let config = serde_json::json!({
        "dataDir": data_dir.to_string_lossy().to_string()
    });
    
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("序列化配置失败: {}", e))?;
    
    // 先写同目录临时文件再原子替换，避免写入中途失败把原书签截断。
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_file = config_file.with_file_name(format!(
        ".config.json.tmp-{}-{}-{}",
        std::process::id(),
        nanos,
        MIGRATE_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::write(&tmp_file, json).map_err(|e| {
        let _ = fs::remove_file(&tmp_file);
        format!("写入配置文件失败: {}", e)
    })?;
    fs::rename(&tmp_file, &config_file).map_err(|e| {
        let _ = fs::remove_file(&tmp_file);
        format!("替换配置文件失败: {}", e)
    })?;
    
    Ok(())
}

pub fn init_config() {
    if let Some(dir) = load_config_from_file() {
        let mut config_dir = CONFIG_DIR.lock().unwrap();
        *config_dir = Some(dir);
    }
}

#[tauri::command]
pub fn get_data_directory() -> String {
    get_data_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub fn set_data_directory(new_dir: String) -> Result<String, String> {
    // 切换前先独占本地搜索并关闭旧索引库句柄；扫描进行中则拒绝切换，避免写到一半换库。
    let _local_search_guard = super::local_search::suspend_for_data_migration()?;
    let new_path = PathBuf::from(&new_dir);
    
    if !new_path.exists() {
        fs::create_dir_all(&new_path)
            .map_err(|e| format!("创建目录失败: {}", e))?;
    }
    
    save_config_to_file(&new_path)?;
    
    {
        let mut config_dir = CONFIG_DIR.lock().unwrap();
        *config_dir = Some(new_path.clone());
    }

    // 数据目录变更后通知 AI 模块重新加载配置与指标
    crate::ai::reload_for_dir_change();

    Ok(new_dir)
}

#[derive(Debug, Clone)]
struct MigrateItem {
    /// 顶层项名字（相对 old_path / new_path）。
    name: String,
    is_dir: bool,
}

static MIGRATE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 在 `parent` 下创建唯一的隐藏临时目录（暂存区 / 备份区）。
fn create_unique_dir(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = MIGRATE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = parent.join(format!("{}-{}-{}-{}", prefix, pid, nanos, seq));
        match fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(format!("创建临时目录 {} 失败: {}", dir.display(), e));
            }
        }
    }
    Err(format!("创建临时目录失败：{} 下名称持续冲突", parent.display()))
}

fn remove_migrated_item(path: &Path, is_dir: bool) -> Result<(), String> {
    if fs::symlink_metadata(path).is_err() {
        return Ok(());
    }
    let res = if is_dir {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    res.map_err(|e| format!("清理回滚副本 {} 失败: {}", path.display(), e))
}

fn copy_file_verified(src: &Path, dst: &Path) -> Result<(), String> {
    let expected = fs::metadata(src)
        .map_err(|e| format!("读取源文件 {} 失败: {}", src.display(), e))?
        .len();
    let copied = fs::copy(src, dst)
        .map_err(|e| format!("复制 {} 失败: {}", src.display(), e))?;
    let actual = fs::metadata(dst)
        .map_err(|e| format!("校验目标文件 {} 失败: {}", dst.display(), e))?
        .len();
    if copied != expected || actual != expected {
        return Err(format!(
            "复制 {} 后大小校验失败（期望 {} 字节，复制 {} 字节，目标 {} 字节）",
            src.display(),
            expected,
            copied,
            actual
        ));
    }
    // 逐字节比对源与目标，确保复制内容完全一致（迁移是一次性操作，宁可多读一遍）。
    let mut src_file = fs::File::open(src)
        .map_err(|e| format!("重新打开源文件 {} 校验失败: {}", src.display(), e))?;
    let mut dst_file = fs::File::open(dst)
        .map_err(|e| format!("打开目标文件 {} 校验失败: {}", dst.display(), e))?;
    let mut src_buf = [0u8; 64 * 1024];
    let mut dst_buf = [0u8; 64 * 1024];
    loop {
        let sn = src_file
            .read(&mut src_buf)
            .map_err(|e| format!("读取源文件 {} 校验失败: {}", src.display(), e))?;
        let dn = dst_file
            .read(&mut dst_buf)
            .map_err(|e| format!("读取目标文件 {} 校验失败: {}", dst.display(), e))?;
        if sn != dn || src_buf[..sn] != dst_buf[..dn] {
            return Err(format!(
                "复制 {} 后内容校验不一致（目标 {}）",
                src.display(),
                dst.display()
            ));
        }
        if sn == 0 {
            break;
        }
    }
    Ok(())
}

/// 把目录树完整复制到目标暂存区（源保持不动），返回复制的普通文件数。
/// 遇到符号链接 / 设备 / FIFO 等无法保证语义的条目直接报错。
fn copy_tree_to_staging(src: &Path, dst: &Path) -> Result<usize, String> {
    fs::create_dir(dst).map_err(|e| format!("创建暂存目录 {} 失败: {}", dst.display(), e))?;
    let mut count = 0usize;
    let mut stack = vec![(src.to_path_buf(), dst.to_path_buf())];
    while let Some((sdir, ddir)) = stack.pop() {
        let entries = fs::read_dir(&sdir)
            .map_err(|e| format!("读取目录 {} 失败: {}", sdir.display(), e))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("遍历目录 {} 失败: {}", sdir.display(), e))?;
            let p = entry.path();
            let target = ddir.join(entry.file_name());
            let ft = entry
                .file_type()
                .map_err(|e| format!("读取条目类型 {} 失败: {}", p.display(), e))?;
            if ft.is_dir() {
                fs::create_dir(&target)
                    .map_err(|e| format!("创建暂存目录 {} 失败: {}", target.display(), e))?;
                stack.push((p, target));
            } else if ft.is_file() {
                copy_file_verified(&p, &target)?;
                count += 1;
            } else {
                return Err(format!(
                    "目录 {} 内包含符号链接或特殊文件 {}，无法保证完整迁移",
                    sdir.display(),
                    p.display()
                ));
            }
        }
    }
    Ok(count)
}

fn cleanup_finalized_copies(new_root: &Path, finalized: &[MigrateItem]) -> Vec<String> {
    let mut warnings = Vec::new();
    for item in finalized.iter().rev() {
        if let Err(e) = remove_migrated_item(&new_root.join(&item.name), item.is_dir) {
            warnings.push(e);
        }
    }
    warnings
}

fn format_cleanup_warnings(warnings: &[String]) -> String {
    if warnings.is_empty() {
        String::new()
    } else {
        format!("\n另有清理告警：\n{}", warnings.join("\n"))
    }
}

/// 迁移事务核心：
/// 1. 只读预检（安全、嵌套、本地搜索配置、目标同名冲突）全部通过后才动文件；
/// 2. 独占本地搜索并关闭 redb 句柄，拒绝在扫描进行中迁移；
/// 3. 先把所有选中项复制到目标目录内的隐藏暂存区并逐个校验大小；
///    （本地搜索配置若需改写，也在暂存区完成）
/// 4. 把暂存项重命名到目标正式位置，再把源正式项重命名进源目录内的隐藏备份区；
///    任一步失败都回滚：恢复源名称并删除目标副本，源数据保持原样；
/// 5. 完成后原子写入数据目录书签并切换运行目录，最后清理隐藏备份。
///    备份清理失败只留隐藏副本，不丢数据也不影响新目录使用。
fn migrate_data_files_inner(
    old_dir: String,
    new_dir: String,
    migrate_unknown: Option<bool>,
    switch_data_dir: bool,
) -> Result<usize, String> {
    let migrate_unknown = migrate_unknown.unwrap_or(false);
    let old_path = PathBuf::from(&old_dir);
    let new_path = PathBuf::from(&new_dir);

    if !old_path.exists() {
        return Err("源目录不存在".to_string());
    }

    // 层 3：源==目标 → noop
    let old_resolved = resolve_lenient(&old_path);
    let new_resolved_prelim = resolve_lenient(&new_path);
    if old_resolved == new_resolved_prelim {
        return Ok(0);
    }

    // 层 1：目标黑名单
    let safety = check_data_dir_safety(new_dir.clone());
    if safety.level == DataDirSafety::Forbidden {
        return Err(format!("目标目录不安全，拒绝迁移：{}", safety.message));
    }

    // 层 2：源与目标嵌套
    if is_nested(&new_resolved_prelim, &old_resolved)
        || is_nested(&old_resolved, &new_resolved_prelim)
    {
        return Err(format!(
            "源目录与目标目录存在嵌套关系，拒绝迁移以避免自我迁移 / 数据丢失：\n  源：{}\n  目标：{}",
            old_resolved.display(),
            new_resolved_prelim.display()
        ));
    }

    // 迁移全程独占本地搜索并关闭索引库句柄；任何提前返回都会在 Drop 时释放。
    let _local_search_guard = super::local_search::suspend_for_data_migration()?;

    // 严格检查本地搜索配置 / 索引位置：无法安全迁移时，在改动任何文件前拒绝。
    let search_plan = inspect_local_search_migration(&old_path, &new_path)?;

    // 层 4：先分类，再决定搬哪些。hidden 永不搬（跟 py-muti-scrcpy 一致）。
    let (known, unknown, _hidden) = classify_data_entries_impl(&old_path);
    let known_names: HashSet<String> = known.iter().map(|e| e.name.clone()).collect();
    let entries_to_migrate: Vec<&DataEntry> = if migrate_unknown {
        known.iter().chain(unknown.iter()).collect()
    } else {
        known.iter().collect()
    };

    let mut items: Vec<MigrateItem> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();
    for entry in entries_to_migrate {
        let src = old_path.join(&entry.name);
        if src.is_dir() {
            if known_names.contains(&entry.name) {
                if seen_names.insert(entry.name.clone()) {
                    items.push(MigrateItem {
                        name: entry.name.clone(),
                        is_dir: true,
                    });
                }
            } else if migrate_unknown {
                println!(
                    "[CONFIG] 跳过目录 {}（迁移只搬 aigo 认识的目录与顶层文件）",
                    entry.name
                );
            }
            continue;
        }
        if src.is_file() {
            if seen_names.insert(entry.name.clone()) {
                items.push(MigrateItem {
                    name: entry.name.clone(),
                    is_dir: false,
                });
            }
        } else if migrate_unknown {
            println!("[CONFIG] 跳过非普通文件项 {}", entry.name);
        }
    }

    // 预检：所有待迁移源项必须是普通文件/目录（拒绝符号链接等），
    // 且目标位置不能已有同名项（绝不覆盖用户已有数据）。
    for item in &items {
        let src = old_path.join(&item.name);
        let meta = fs::symlink_metadata(&src)
            .map_err(|e| format!("读取源项 {} 失败: {}", src.display(), e))?;
        let ft = meta.file_type();
        if ft.is_symlink() {
            return Err(format!(
                "待迁移项 {} 是符号链接，无法保证完整迁移，已拒绝（源数据未改动）",
                src.display()
            ));
        }
        if item.is_dir && !ft.is_dir() {
            return Err(format!("源目录 {} 类型异常，已拒绝迁移", src.display()));
        }
        if !item.is_dir && !ft.is_file() {
            return Err(format!("源文件 {} 类型异常，已拒绝迁移", src.display()));
        }
        let dst = new_path.join(&item.name);
        if fs::symlink_metadata(&dst).is_ok() {
            return Err(format!(
                "目标目录已存在同名项 {}，为避免覆盖已拒绝迁移（源数据未改动）",
                dst.display()
            ));
        }
    }
    if let Some(rel) = &search_plan.rewritten_index_rel {
        let dst_idx = new_path.join(rel);
        if fs::symlink_metadata(&dst_idx).is_ok() {
            return Err(format!(
                "目标位置已存在本地搜索索引路径 {}，为避免覆盖已拒绝迁移（源数据未改动）",
                dst_idx.display()
            ));
        }
    }

    // 预检通过后才创建目标目录（若原本不存在）。
    let created_new_root = match fs::symlink_metadata(&new_path) {
        Ok(meta) => {
            if !meta.is_dir() {
                return Err(format!(
                    "目标路径 {} 不是目录，已拒绝迁移",
                    new_path.display()
                ));
            }
            false
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(&new_path)
                .map_err(|e| format!("创建目标目录失败: {}", e))?;
            true
        }
        Err(e) => return Err(format!("读取目标目录 {} 失败: {}", new_path.display(), e)),
    };
    let new_resolved = resolve_lenient(&new_path);
    // 建目录后再校一遍嵌套，防 symlink 惊喜
    if is_nested(&new_resolved, &old_resolved) || is_nested(&old_resolved, &new_resolved) {
        if created_new_root {
            let _ = fs::remove_dir(&new_path);
        }
        return Err("创建目标目录后发现与源嵌套（可能是 symlink），拒绝迁移。".to_string());
    }

    let staging_dir = match create_unique_dir(&new_path, ".ai-go-migrate-staging") {
        Ok(d) => d,
        Err(e) => {
            if created_new_root {
                let _ = fs::remove_dir(&new_path);
            }
            return Err(format!("创建目标暂存区失败: {}", e));
        }
    };

    // 阶段一：只复制到暂存区，源目录完全不动。
    let mut migrated_count = 0usize;
    for item in &items {
        let src = old_path.join(&item.name);
        let staged = staging_dir.join(&item.name);
        let res = if item.is_dir {
            copy_tree_to_staging(&src, &staged)
        } else {
            copy_file_verified(&src, &staged).map(|_| 1usize)
        };
        match res {
            Ok(n) => migrated_count += n,
            Err(e) => {
                let _ = fs::remove_dir_all(&staging_dir);
                if created_new_root {
                    let _ = fs::remove_dir(&new_path);
                }
                return Err(format!(
                    "复制 {} 到目标暂存区失败，已回滚（源数据未改动）: {}",
                    item.name, e
                ));
            }
        }
    }
    // 本地搜索索引在旧数据目录内：改写配置中的绝对路径（写进暂存副本）。
    if let Some(content) = &search_plan.rewritten_config {
        let staged_cfg = staging_dir.join("local_search_config.json");
        if let Err(e) = fs::write(&staged_cfg, content) {
            let _ = fs::remove_dir_all(&staging_dir);
            if created_new_root {
                let _ = fs::remove_dir(&new_path);
            }
            return Err(format!(
                "改写本地搜索配置失败，已回滚（源数据未改动）: {}",
                e
            ));
        }
    }

    // 阶段二：同一目标文件系统内 rename，把暂存项换入正式位置。
    let mut finalized: Vec<MigrateItem> = Vec::new();
    let mut finalize_failure: Option<(String, std::io::Error)> = None;
    for item in &items {
        let staged = staging_dir.join(&item.name);
        let dest = new_path.join(&item.name);
        match fs::rename(&staged, &dest) {
            Ok(()) => finalized.push(item.clone()),
            Err(e) => {
                finalize_failure = Some((item.name.clone(), e));
                break;
            }
        }
    }
    if let Some((failed, e)) = finalize_failure {
        let warnings = cleanup_finalized_copies(&new_path, &finalized);
        let _ = fs::remove_dir_all(&staging_dir);
        if created_new_root {
            let _ = fs::remove_dir(&new_path);
        }
        return Err(format!(
            "把暂存项移入目标目录失败（{}），已回滚（源数据未改动）: {}{}",
            failed,
            e,
            format_cleanup_warnings(&warnings)
        ));
    }
    let _ = fs::remove_dir(&staging_dir);

    // 阶段三：在源目录内创建隐藏备份区，把源正式项原子改名进去。
    // 改名成功一个就记录一个；全部成功后才视为可提交。
    let backup_dir = match create_unique_dir(&old_path, ".ai-go-migrate-backup") {
        Ok(d) => d,
        Err(e) => {
            let warnings = cleanup_finalized_copies(&new_path, &finalized);
            if created_new_root {
                let _ = fs::remove_dir(&new_path);
            }
            return Err(format!(
                "创建源目录备份区失败，已回滚（源数据未改动）: {}{}",
                e,
                format_cleanup_warnings(&warnings)
            ));
        }
    };
    let mut backed_up: Vec<MigrateItem> = Vec::new();
    let mut backup_failure: Option<(String, std::io::Error)> = None;
    for item in &items {
        let src = old_path.join(&item.name);
        let bak = backup_dir.join(&item.name);
        match fs::rename(&src, &bak) {
            Ok(()) => backed_up.push(item.clone()),
            Err(e) => {
                backup_failure = Some((item.name.clone(), e));
                break;
            }
        }
    }
    if let Some((failed, e)) = backup_failure {
        let mut restore_failures: Vec<String> = Vec::new();
        for item in backed_up.iter().rev() {
            if let Err(re) = fs::rename(backup_dir.join(&item.name), old_path.join(&item.name)) {
                restore_failures.push(format!("{}: {}", item.name, re));
            }
        }
        if restore_failures.is_empty() {
            let warnings = cleanup_finalized_copies(&new_path, &finalized);
            let _ = fs::remove_dir(&backup_dir);
            if created_new_root {
                let _ = fs::remove_dir(&new_path);
            }
            return Err(format!(
                "提交迁移失败（{} 移入备份区失败），已回滚（源数据已恢复）: {}{}",
                failed,
                e,
                format_cleanup_warnings(&warnings)
            ));
        }
        // 恢复不完整：保留目标完整副本与原备份，绝不删除任何一份数据。
        return Err(format!(
            "提交迁移失败（{} 移入备份区失败: {}），且回滚恢复源项时部分失败：{}。\n为保护数据未删除任何副本：完整迁移副本在 {}，仍留在备份区的源项在 {}。",
            failed,
            e,
            restore_failures.join("；"),
            new_path.display(),
            backup_dir.display()
        ));
    }

    // 阶段四：原子写入书签并切换内存中的当前数据目录。
    if switch_data_dir {
        if let Err(e) = save_config_to_file(&new_path) {
            let mut restore_failures: Vec<String> = Vec::new();
            for item in backed_up.iter().rev() {
                if let Err(re) =
                    fs::rename(backup_dir.join(&item.name), old_path.join(&item.name))
                {
                    restore_failures.push(format!("{}: {}", item.name, re));
                }
            }
            if restore_failures.is_empty() {
                let warnings = cleanup_finalized_copies(&new_path, &finalized);
                let _ = fs::remove_dir(&backup_dir);
                if created_new_root {
                    let _ = fs::remove_dir(&new_path);
                }
                return Err(format!(
                    "写入数据目录配置失败，已回滚（源数据已恢复）: {}{}",
                    e,
                    format_cleanup_warnings(&warnings)
                ));
            }
            return Err(format!(
                "写入数据目录配置失败（{}），且回滚恢复源项时部分失败：{}。\n为保护数据未删除任何副本：完整迁移副本在 {}，仍留在备份区的源项在 {}。",
                e,
                restore_failures.join("；"),
                new_path.display(),
                backup_dir.display()
            ));
        }
        {
            let mut config_dir = CONFIG_DIR.lock().unwrap();
            *config_dir = Some(new_path.clone());
        }
        crate::ai::reload_for_dir_change();
    }

    // 已提交：清理隐藏备份里的旧副本。清理失败只留下隐藏备份，不丢数据。
    if let Err(e) = fs::remove_dir_all(&backup_dir) {
        println!(
            "[CONFIG] 警告：迁移已提交，但清理备份目录 {} 失败: {}（可手动删除该隐藏目录）",
            backup_dir.display(),
            e
        );
    }
    for item in &finalized {
        println!("[CONFIG] 已迁移: {}", item.name);
    }
    Ok(migrated_count)
}

/// 仅做事务化文件迁移，不改运行中的数据目录书签（仅供单元测试，
/// 不注册为 Tauri 命令；应用内统一走 `migrate_data_directory`）。
#[cfg(test)]
fn migrate_data_files(
    old_dir: String,
    new_dir: String,
    migrate_unknown: Option<bool>,
) -> Result<usize, String> {
    migrate_data_files_inner(old_dir, new_dir, migrate_unknown, false)
}

/// 应用内使用的原子入口：迁移 + 书签写入 + 切换数据目录一起完成；
/// 任一步失败都会回滚文件迁移并保持旧数据目录不变。
#[tauri::command]
pub fn migrate_data_directory(
    old_dir: String,
    new_dir: String,
    migrate_unknown: Option<bool>,
) -> Result<usize, String> {
    migrate_data_files_inner(old_dir, new_dir, migrate_unknown, true)
}

#[tauri::command]
pub fn get_data_files_info() -> Result<serde_json::Value, String> {
    let data_dir = get_data_dir();
    
    let mut history_count = 0;
    let mut fields_count = 0;
    let mut db_connections_count = 0;
    let mut llm_count = 0;
    let mut total_size = 0u64;
    
    if let Ok(entries) = fs::read_dir(&data_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(file_name) = path.file_name() {
                    let name = file_name.to_string_lossy().to_string();
                    let is_json = name.ends_with(".json");
                    let is_jsonl = name.ends_with(".jsonl");
                    if is_json || is_jsonl {
                        if name.starts_with("llm_") {
                            llm_count += 1;
                        } else if name.starts_with("fields_") {
                            fields_count += 1;
                        } else if name == "db_connections.json" {
                            db_connections_count += 1;
                        } else if is_json {
                            history_count += 1;
                        }

                        if let Ok(metadata) = fs::metadata(&path) {
                            total_size += metadata.len();
                        }
                    }
                }
            }
        }
    }
    
    Ok(serde_json::json!({
        "historyCount": history_count,
        "fieldsCount": fields_count,
        "dbConnectionsCount": db_connections_count,
        "llmCount": llm_count,
        "totalSize": total_size,
        "directory": data_dir.to_string_lossy().to_string()
    }))
}

fn get_api_test_data_file() -> PathBuf {
    get_data_dir().join("api_test_data.json")
}

#[tauri::command]
pub fn save_api_test_data(key: String, data: serde_json::Value) -> Result<(), String> {
    let data_file = get_api_test_data_file();
    
    let mut all_data: serde_json::Map<String, serde_json::Value> = if data_file.exists() {
        match fs::read_to_string(&data_file) {
            Ok(content) => {
                match serde_json::from_str::<serde_json::Value>(&content) {
                    Ok(json) => {
                        if let Some(obj) = json.as_object() {
                            obj.clone()
                        } else {
                            serde_json::Map::new()
                        }
                    }
                    Err(_) => serde_json::Map::new()
                }
            }
            Err(_) => serde_json::Map::new()
        }
    } else {
        serde_json::Map::new()
    };
    
    all_data.insert(key, data);
    
    let json = serde_json::to_string_pretty(&all_data)
        .map_err(|e| format!("序列化数据失败: {}", e))?;
    
    fs::write(&data_file, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    Ok(())
}

#[tauri::command]
pub fn load_api_test_data(key: String) -> Result<serde_json::Value, String> {
    let data_file = get_api_test_data_file();
    
    if !data_file.exists() {
        return Ok(serde_json::Value::Null);
    }
    
    match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(obj) = json.as_object() {
                        if let Some(value) = obj.get(&key) {
                            Ok(value.clone())
                        } else {
                            Ok(serde_json::Value::Null)
                        }
                    } else {
                        Ok(serde_json::Value::Null)
                    }
                }
                Err(e) => Err(format!("解析数据失败: {}", e))
            }
        }
        Err(e) => Err(format!("读取文件失败: {}", e))
    }
}

#[tauri::command]
pub fn delete_api_test_data(key: String) -> Result<(), String> {
    let data_file = get_api_test_data_file();
    
    if !data_file.exists() {
        return Ok(());
    }
    
    let mut all_data: serde_json::Map<String, serde_json::Value> = match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(obj) = json.as_object() {
                        obj.clone()
                    } else {
                        return Ok(());
                    }
                }
                Err(_) => return Ok(())
            }
        }
        Err(_) => return Ok(())
    };
    
    all_data.remove(&key);
    
    if all_data.is_empty() {
        let _ = fs::remove_file(&data_file);
    } else {
        let json = serde_json::to_string_pretty(&all_data)
            .map_err(|e| format!("序列化数据失败: {}", e))?;
        
        fs::write(&data_file, json)
            .map_err(|e| format!("写入文件失败: {}", e))?;
    }
    
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnectionConfig {
    pub name: String,
    pub db_type: String,
    pub url: String,
}

fn get_db_connections_file() -> PathBuf {
    get_data_dir().join("db_connections.json")
}

#[tauri::command]
pub fn save_db_connection_config(config: DbConnectionConfig) -> Result<(), String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 保存配置到文件: {:?}", data_file);
    println!("[DB连接配置] 配置名称: {}, 类型: {}", config.name, config.db_type);
    
    let mut configs: Vec<DbConnectionConfig> = if data_file.exists() {
        match fs::read_to_string(&data_file) {
            Ok(content) => {
                match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                    Ok(list) => list,
                    Err(e) => {
                        println!("[DB连接配置] 警告: 解析现有配置失败: {}", e);
                        Vec::new()
                    }
                }
            }
            Err(e) => {
                println!("[DB连接配置] 警告: 读取现有配置失败: {}", e);
                Vec::new()
            }
        }
    } else {
        println!("[DB连接配置] 配置文件不存在，将创建新文件");
        Vec::new()
    };
    
    let existing_index = configs.iter().position(|c| c.name == config.name);
    if let Some(index) = existing_index {
        println!("[DB连接配置] 覆盖已存在的配置: {}", config.name);
        configs[index] = config;
    } else {
        println!("[DB连接配置] 添加新配置: {}", config.name);
        configs.push(config);
    }
    
    let json = serde_json::to_string_pretty(&configs)
        .map_err(|e| format!("序列化数据失败: {}", e))?;
    
    fs::write(&data_file, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    println!("[DB连接配置] 保存成功，当前共 {} 个配置", configs.len());
    Ok(())
}

#[tauri::command]
pub fn load_db_connection_configs() -> Result<Vec<DbConnectionConfig>, String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 从文件加载配置: {:?}", data_file);
    
    if !data_file.exists() {
        println!("[DB连接配置] 配置文件不存在，返回空列表");
        return Ok(Vec::new());
    }
    
    match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                Ok(configs) => {
                    println!("[DB连接配置] 加载成功，共 {} 个配置", configs.len());
                    Ok(configs)
                },
                Err(e) => {
                    println!("[DB连接配置] 错误: 解析配置文件失败: {}", e);
                    Err(format!("解析数据失败: {}", e))
                }
            }
        }
        Err(e) => {
            println!("[DB连接配置] 错误: 读取配置文件失败: {}", e);
            Err(format!("读取文件失败: {}", e))
        }
    }
}

#[tauri::command]
pub fn delete_db_connection_config(name: String) -> Result<(), String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 删除配置: {}", name);
    println!("[DB连接配置] 配置文件: {:?}", data_file);
    
    if !data_file.exists() {
        println!("[DB连接配置] 配置文件不存在，无需删除");
        return Ok(());
    }
    
    let mut configs: Vec<DbConnectionConfig> = match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                Ok(list) => list,
                Err(e) => {
                    println!("[DB连接配置] 警告: 解析配置文件失败: {}", e);
                    return Ok(())
                }
            }
        }
        Err(e) => {
            println!("[DB连接配置] 警告: 读取配置文件失败: {}", e);
            return Ok(())
        }
    };
    
    let before_count = configs.len();
    configs.retain(|c| c.name != name);
    let after_count = configs.len();
    
    if before_count == after_count {
        println!("[DB连接配置] 未找到配置: {}", name);
        return Ok(());
    }
    
    println!("[DB连接配置] 已删除配置: {}，剩余 {} 个", name, after_count);
    
    if configs.is_empty() {
        println!("[DB连接配置] 配置列表为空，删除文件: {:?}", data_file);
        let _ = fs::remove_file(&data_file);
    } else {
        let json = serde_json::to_string_pretty(&configs)
            .map_err(|e| format!("序列化数据失败: {}", e))?;
        
        fs::write(&data_file, json)
            .map_err(|e| format!("写入文件失败: {}", e))?;
    }
    
    Ok(())
}

// ============================================================================
// 单元测试 —— 与 py-muti-scrcpy 的 tests/test_automation_storage_paths.py 对齐
// ============================================================================
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write_file(dir: &Path, name: &str, content: &str) {
        std::fs::write(dir.join(name), content).unwrap();
    }

    // -------- check_data_dir_safety --------

    #[test]
    fn safety_forbids_tmp() {
        let s = check_data_dir_safety("/tmp".to_string());
        assert_eq!(s.level, DataDirSafety::Forbidden);
    }

    #[test]
    fn safety_forbids_root() {
        let s = check_data_dir_safety("/".to_string());
        assert_eq!(s.level, DataDirSafety::Forbidden);
    }

    #[test]
    fn safety_ok_for_empty_dir() {
        let tmp = TempDir::new().unwrap();
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Ok);
    }

    #[test]
    fn safety_ok_for_nonexistent_dir() {
        let tmp = TempDir::new().unwrap();
        let p = tmp.path().join("will-create");
        let s = check_data_dir_safety(p.to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Ok);
    }

    #[test]
    fn safety_ok_for_aigo_dir() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "history_users.json", "[]");
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Ok);
    }

    #[test]
    fn safety_risky_for_non_aigo_content() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "README.txt", "hello");
        write_file(tmp.path(), "notes.md", "hi");
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Risky);
    }

    #[test]
    fn safety_forbids_dev_dir_with_package_json() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "package.json", "{}");
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Forbidden);
        assert!(s.message.contains("开发项目"));
    }

    #[test]
    fn safety_forbids_dev_dir_with_git() {
        let tmp = TempDir::new().unwrap();
        std::fs::create_dir(tmp.path().join(".git")).unwrap();
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Forbidden);
    }

    #[test]
    fn safety_forbids_dev_dir_with_cargo_toml() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "Cargo.toml", "[package]");
        let s = check_data_dir_safety(tmp.path().to_string_lossy().to_string());
        assert_eq!(s.level, DataDirSafety::Forbidden);
    }

    // -------- classify_data_entries_impl --------

    #[test]
    fn classify_splits_known_unknown_and_hidden() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "history_users.json", "[]");
        write_file(tmp.path(), "llm_metrics.jsonl", "");
        write_file(tmp.path(), "readme.txt", "not aigo");
        write_file(tmp.path(), ".hidden", "hidden");
        write_file(tmp.path(), ".DS_Store", "mac");
        std::fs::create_dir(tmp.path().join("some_dir")).unwrap();

        let (known, unknown, hidden) = classify_data_entries_impl(tmp.path());
        let known_names: Vec<String> = known.iter().map(|e| e.name.clone()).collect();
        let unknown_names: Vec<String> = unknown.iter().map(|e| e.name.clone()).collect();
        let hidden_names: Vec<String> = hidden.iter().map(|e| e.name.clone()).collect();

        assert!(known_names.contains(&"history_users.json".to_string()));
        assert!(known_names.contains(&"llm_metrics.jsonl".to_string()));
        assert_eq!(known.len(), 2);

        assert!(unknown_names.contains(&"readme.txt".to_string()));
        assert!(unknown_names.contains(&"some_dir".to_string()));
        assert_eq!(unknown.len(), 2);

        assert!(hidden_names.contains(&".hidden".to_string()));
        assert!(hidden_names.contains(&".DS_Store".to_string()));
        assert_eq!(hidden.len(), 2);
    }

    // -------- preview_data_migration --------

    #[test]
    fn preview_is_read_only() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_file(&old, "random.txt", "x");
        write_file(&old, ".DS_Store", "mac");

        let preview = preview_data_migration(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
        )
        .unwrap();

        assert!(preview.nesting_error.is_none());
        assert_eq!(preview.safety.level, DataDirSafety::Ok);
        assert_eq!(preview.known.len(), 1);
        assert_eq!(preview.unknown.len(), 1);
        assert_eq!(preview.hidden.len(), 1);
        // 源目录一定原状
        assert!(old.join("history_a.json").is_file());
        assert!(old.join("random.txt").is_file());
        assert!(old.join(".DS_Store").is_file());
    }

    #[test]
    fn preview_reports_nesting() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        std::fs::create_dir(&old).unwrap();
        let new = old.join("sub");
        write_file(&old, "history_a.json", "[]");

        let preview = preview_data_migration(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
        )
        .unwrap();

        assert!(preview.nesting_error.is_some());
        let err = preview.nesting_error.unwrap();
        assert!(err.contains("嵌套"));
    }

    // -------- migrate_data_files --------

    #[test]
    fn migrate_default_skips_unknown() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_file(&old, "llm_metrics.jsonl", "");
        write_file(&old, "random.txt", "x");
        std::fs::create_dir(old.join("some_dir")).unwrap();
        write_file(&old.join("some_dir"), "nested.txt", "n");

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        assert_eq!(count, 2);
        assert!(new.join("history_a.json").is_file());
        assert!(new.join("llm_metrics.jsonl").is_file());
        // unknown 原地不动
        assert!(old.join("random.txt").is_file());
        assert!(old.join("some_dir").join("nested.txt").is_file());
        assert!(!new.join("random.txt").exists());
        assert!(!new.join("some_dir").exists());
    }

    #[test]
    fn migrate_with_unknown_moves_top_level_files() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_file(&old, "random.txt", "x");
        // 子目录：即便 migrate_unknown=true 也不递归展开
        std::fs::create_dir(old.join("some_dir")).unwrap();
        write_file(&old.join("some_dir"), "nested.txt", "n");

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            Some(true),
        )
        .unwrap();

        // history_a.json + random.txt = 2；some_dir 是目录不搬
        assert_eq!(count, 2);
        assert!(new.join("history_a.json").is_file());
        assert!(new.join("random.txt").is_file());
        // 子目录被跳过 —— 保留在源
        assert!(old.join("some_dir").join("nested.txt").is_file());
        assert!(!new.join("some_dir").exists());
    }

    #[test]
    fn migrate_same_dir_is_noop() {
        let tmp = TempDir::new().unwrap();
        write_file(tmp.path(), "history_a.json", "[]");
        let path = tmp.path().to_string_lossy().to_string();
        let count = migrate_data_files(path.clone(), path.clone(), None).unwrap();
        assert_eq!(count, 0);
        assert!(tmp.path().join("history_a.json").is_file());
    }

    #[test]
    fn migrate_rejects_nested_target() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        let new = old.join("sub");

        let result = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        );
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("嵌套"));
        // 源保持原状
        assert!(old.join("history_a.json").is_file());
    }

    #[test]
    fn migrate_never_moves_hidden_even_with_migrate_unknown() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_file(&old, ".DS_Store", "mac");
        write_file(&old, ".hidden", "secret");

        // 即便 migrate_unknown=true，hidden 也不该被搬走
        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            Some(true),
        )
        .unwrap();

        // 只搬 history_a.json
        assert_eq!(count, 1);
        assert!(new.join("history_a.json").is_file());
        // hidden 原地不动
        assert!(old.join(".DS_Store").is_file());
        assert!(old.join(".hidden").is_file());
        assert!(!new.join(".DS_Store").exists());
        assert!(!new.join(".hidden").exists());
    }

    #[test]
    fn migrate_rejects_forbidden_target() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");

        // /tmp 是黑名单
        let result = migrate_data_files(
            old.to_string_lossy().to_string(),
            "/tmp".to_string(),
            None,
        );
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("不安全"));
        // 源保持原状
        assert!(old.join("history_a.json").is_file());
    }

    // -------- 本地搜索索引随数据目录迁移 --------

    fn write_search_config(root: &Path, index_dir: &Path) {
        let cfg = LocalSearchConfig {
            index_dir: index_dir.to_string_lossy().to_string(),
        };
        write_file(
            root,
            "local_search_config.json",
            &serde_json::to_string_pretty(&cfg).unwrap(),
        );
    }

    fn read_search_config(root: &Path) -> LocalSearchConfig {
        let raw = std::fs::read_to_string(root.join("local_search_config.json")).unwrap();
        serde_json::from_str(&raw).unwrap()
    }

    fn assert_no_migration_leftovers(dir: &Path) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            assert!(
                !name.starts_with(".ai-go-migrate-"),
                "不应残留迁移临时目录: {}",
                name
            );
        }
    }

    #[test]
    fn migrate_default_local_search_index_and_empty_config() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_search_config(&old, Path::new(""));
        std::fs::create_dir_all(old.join("local_search")).unwrap();
        write_file(&old.join("local_search"), "index.redb", "DBDATA");
        write_file(&old.join("local_search"), "roots.json", "{\"roots\":[]}");
        write_file(&old.join("local_search"), "nested_dir_note.txt", "keep");

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        // history + config + 3 个索引目录内文件
        assert_eq!(count, 5);
        assert_eq!(
            std::fs::read_to_string(new.join("local_search").join("index.redb")).unwrap(),
            "DBDATA"
        );
        assert!(new.join("local_search").join("roots.json").is_file());
        assert!(new.join("history_a.json").is_file());
        assert!(!old.join("local_search").exists());
        assert!(!old.join("local_search_config.json").exists());
        assert_eq!(read_search_config(&new).index_dir, "");
        assert_no_migration_leftovers(&old);
        assert_no_migration_leftovers(&new);
    }

    #[test]
    fn migrate_custom_search_index_inside_old_rewrites_config_path() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        let old_index = old.join("myindex");
        std::fs::create_dir_all(old_index.join("sub")).unwrap();
        write_file(&old_index, "index.redb", "CUSTOM-DB");
        write_file(&old_index.join("sub"), "roots.json", "{}");
        write_search_config(&old, &old_index);
        write_file(&old, "history_a.json", "[]");

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        // config + history + index.redb + sub/roots.json
        assert_eq!(count, 4);
        let new_index = new.join("myindex");
        assert_eq!(
            std::fs::read_to_string(new_index.join("index.redb")).unwrap(),
            "CUSTOM-DB"
        );
        assert!(new_index.join("sub").join("roots.json").is_file());
        assert_eq!(
            read_search_config(&new).index_dir,
            new_index.to_string_lossy().to_string()
        );
        assert!(!old_index.exists());
        assert!(!old.join("local_search_config.json").exists());
        assert_no_migration_leftovers(&old);
        assert_no_migration_leftovers(&new);
    }

    #[test]
    fn migrate_nested_custom_search_index_moves_whole_top_directory() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        let old_index = old.join("store").join("deep").join("index");
        std::fs::create_dir_all(&old_index).unwrap();
        write_file(&old_index, "index.redb", "DEEP-DB");
        write_file(&old.join("store"), "sibling.dat", "keep");
        write_search_config(&old, &old_index);

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        // config + sibling.dat + index.redb
        assert_eq!(count, 3);
        let new_index = new.join("store").join("deep").join("index");
        assert_eq!(
            std::fs::read_to_string(new_index.join("index.redb")).unwrap(),
            "DEEP-DB"
        );
        assert_eq!(
            std::fs::read_to_string(new.join("store").join("sibling.dat")).unwrap(),
            "keep"
        );
        assert_eq!(
            read_search_config(&new).index_dir,
            new_index.to_string_lossy().to_string()
        );
        assert!(!old.join("store").exists());
        assert_no_migration_leftovers(&old);
        assert_no_migration_leftovers(&new);
    }

    #[test]
    fn migrate_external_custom_search_index_keeps_config_and_directory() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        let external = base.path().join("external_index");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir_all(&external).unwrap();
        write_file(&external, "index.redb", "EXTERNAL-DB");
        write_search_config(&old, &external);
        write_file(&old, "history_a.json", "[]");

        let count = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        assert_eq!(count, 2);
        assert_eq!(
            std::fs::read_to_string(external.join("index.redb")).unwrap(),
            "EXTERNAL-DB"
        );
        assert_eq!(
            read_search_config(&new).index_dir,
            external.to_string_lossy().to_string()
        );
        assert!(!old.join("local_search_config.json").exists());
        assert_no_migration_leftovers(&old);
        assert_no_migration_leftovers(&new);
    }

    #[test]
    fn migrate_rejects_broken_search_config_without_touching_anything() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_file(&old, "local_search_config.json", "{ broken");
        std::fs::create_dir(old.join("local_search")).unwrap();
        write_file(&old.join("local_search"), "index.redb", "DB");

        let err = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap_err();

        assert!(err.contains("无法解析"));
        assert!(old.join("history_a.json").is_file());
        assert!(old.join("local_search_config.json").is_file());
        assert_eq!(
            std::fs::read_to_string(old.join("local_search").join("index.redb")).unwrap(),
            "DB"
        );
        assert!(!new.exists());
    }

    #[test]
    fn migrate_rejects_search_index_equal_to_data_dir() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_search_config(&old, &old);

        let err = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            None,
        )
        .unwrap_err();

        assert!(err.contains("数据目录本身"));
        assert!(old.join("history_a.json").is_file());
        assert!(old.join("local_search_config.json").is_file());
        assert!(!new.exists());
    }

    #[test]
    fn migrate_refuses_destination_conflict_with_zero_changes() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir_all(old.join("local_search")).unwrap();
        write_file(&old, "history_a.json", "[]");
        write_search_config(&old, Path::new(""));
        write_file(&old.join("local_search"), "index.redb", "OLD-DB");
        std::fs::create_dir_all(new.join("local_search")).unwrap();
        write_file(&new.join("local_search"), "keep.redb", "KEEP");

        let err = migrate_data_files(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
            Some(true),
        )
        .unwrap_err();

        assert!(err.contains("同名项"));
        // 源全部原样
        assert!(old.join("history_a.json").is_file());
        assert!(old.join("local_search_config.json").is_file());
        assert_eq!(
            std::fs::read_to_string(old.join("local_search").join("index.redb")).unwrap(),
            "OLD-DB"
        );
        // 目标已有内容原样，且没有搬进任何其它项
        assert_eq!(
            std::fs::read_to_string(new.join("local_search").join("keep.redb")).unwrap(),
            "KEEP"
        );
        assert!(!new.join("history_a.json").exists());
        assert!(!new.join("local_search_config.json").exists());
        assert!(!new.join("local_search").join("index.redb").exists());
        assert_no_migration_leftovers(&old);
        assert_no_migration_leftovers(&new);
    }

    #[test]
    fn preview_marks_custom_search_index_dir_as_known() {
        let base = TempDir::new().unwrap();
        let old = base.path().join("old");
        let new = base.path().join("new");
        std::fs::create_dir(&old).unwrap();
        let old_index = old.join("myindex");
        std::fs::create_dir(&old_index).unwrap();
        write_file(&old_index, "index.redb", "DB");
        write_search_config(&old, &old_index);

        let preview = preview_data_migration(
            old.to_string_lossy().to_string(),
            new.to_string_lossy().to_string(),
        )
        .unwrap();
        let known_names: Vec<String> = preview.known.iter().map(|e| e.name.clone()).collect();
        assert!(known_names.contains(&"local_search_config.json".to_string()));
        assert!(known_names.contains(&"myindex".to_string()));
        assert!(preview.unknown.is_empty());
        // 预览只读
        assert!(old_index.join("index.redb").is_file());
    }

    // -------- 结构一致性 --------

    #[test]
    fn is_known_data_file_recognizes_extensions() {
        assert!(is_known_data_file("foo.json"));
        assert!(is_known_data_file("llm_metrics.jsonl"));
        assert!(is_known_data_file("db_connections.json"));
        assert!(!is_known_data_file("readme.txt"));
        assert!(!is_known_data_file(".hidden.json")); // hidden 一律不算 known
        assert!(!is_known_data_file("notes.md"));
    }

    #[test]
    fn is_nested_semantics() {
        assert!(is_nested(Path::new("/a/b/c"), Path::new("/a/b")));
        assert!(is_nested(Path::new("/a/b"), Path::new("/a/b"))); // 自身相等也算
        assert!(!is_nested(Path::new("/a/b"), Path::new("/a/c")));
        assert!(!is_nested(Path::new("/a"), Path::new("/a/b")));
    }
}
