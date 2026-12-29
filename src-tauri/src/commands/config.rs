use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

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
        } else if kind == "dir" && name == "local_search" {
            // 本地搜索索引目录（默认位置）：随配置存储目录一起迁移
            known.push(data_entry);
        } else {
            unknown.push(data_entry);
        }
    }
    (known, unknown, hidden)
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
    
    fs::write(&config_file, json)
        .map_err(|e| format!("写入配置文件失败: {}", e))?;
    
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

/// 迁移数据目录内容 —— 四层防线 + 默认只搬"认识的东西"。
///
/// 参数（Tauri 从 JS 侧传入时用 camelCase：oldDir / newDir / migrateUnknown）：
///   - `old_dir` / `new_dir`：源和目标物理路径
///   - `migrate_unknown`：是否同时搬"不认识的东西"（默认 false）；unknown 里的
///     子目录只搬顶层文件、不递归展开子目录，避免把用户手工放进去的复杂结构
///     整个卷入迁移逻辑。
///
/// 返回：实际搬走的文件数。
///
/// 四层防线（与 py-muti-scrcpy 的 migrate_config_dir 对齐）：
///   [层 1] 目标黑名单：check_data_dir_safety(new) == Forbidden 直接拒绝
///   [层 2] 源与目标嵌套（含彼此）：任一方向父子关系直接拒绝
///   [层 3] 源==目标（resolve 后）：noop 返回 0
///   [层 4] 分类识别：默认只搬 known (.json/.jsonl)；unknown 需显式勾选
#[tauri::command]
pub fn migrate_data_files(
    old_dir: String,
    new_dir: String,
    migrate_unknown: Option<bool>,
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

    if !new_path.exists() {
        fs::create_dir_all(&new_path)
            .map_err(|e| format!("创建目标目录失败: {}", e))?;
    }
    let new_resolved = resolve_lenient(&new_path);
    // 建目录后再校一遍嵌套，防 symlink 惊喜
    if is_nested(&new_resolved, &old_resolved) || is_nested(&old_resolved, &new_resolved) {
        return Err("创建目标目录后发现与源嵌套（可能是 symlink），拒绝迁移。".to_string());
    }

    // 层 4：先分类，再决定搬哪些。hidden 永不搬（跟 py-muti-scrcpy 一致）。
    let (known, unknown, _hidden) = classify_data_entries_impl(&old_path);
    let entries_to_migrate: Vec<&DataEntry> = if migrate_unknown {
        known.iter().chain(unknown.iter()).collect()
    } else {
        known.iter().collect()
    };

    let mut migrated_count = 0;
    let mut failures: Vec<String> = Vec::new();

    for entry in entries_to_migrate {
        let src = old_path.join(&entry.name);
        let dst = new_path.join(&entry.name);

        // 本地搜索索引目录：递归搬走（目录内的 redb 库、roots.json 一并迁移）
        if src.is_dir() && entry.name == "local_search" {
            let src_res = resolve_lenient(&src);
            let dst_res = resolve_lenient(&dst);
            if src_res == dst_res {
                continue;
            }
            match migrate_dir_tree(&src, &dst) {
                Ok(n) => {
                    migrated_count += n;
                    println!("[CONFIG] 迁移目录: {:?}（{} 个文件）", entry.name, n);
                }
                Err(e) => {
                    failures.push(format!("迁移目录 {:?} 失败: {}", entry.name, e));
                    println!("[CONFIG] 迁移目录失败 {:?}: {}", entry.name, e);
                }
            }
            continue;
        }

        // 只搬顶层文件（含 known .json/.jsonl，以及 migrate_unknown 时的 unknown 顶层文件）；
        // unknown 里的子目录 / 非常规文件跳过——避免递归展开陷阱。
        if !src.is_file() {
            if migrate_unknown {
                println!(
                    "[CONFIG] 跳过非文件项 {}（迁移只处理顶层文件，如需搬子目录请手动 mv）",
                    entry.name
                );
            }
            continue;
        }

        // 兜底：如果 src.resolve() == dst.resolve() 就跳过
        let src_res = resolve_lenient(&src);
        let dst_res = resolve_lenient(&dst);
        if src_res == dst_res {
            continue;
        }

        match fs::copy(&src, &dst) {
            Ok(_) => {
                if let Err(e) = fs::remove_file(&src) {
                    failures.push(format!("已复制但删除源文件失败 {:?}: {}", entry.name, e));
                    println!("[CONFIG] 警告：{:?} 已复制到目标，但删除源失败：{}", entry.name, e);
                } else {
                    migrated_count += 1;
                    println!("[CONFIG] 迁移文件: {:?}", entry.name);
                }
            }
            Err(e) => {
                failures.push(format!("复制 {:?} 失败: {}", entry.name, e));
                println!("[CONFIG] 迁移文件失败 {:?}: {}", entry.name, e);
            }
        }
    }

    if !failures.is_empty() {
        return Err(format!(
            "迁移完成 {} 个，但有 {} 项失败：\n{}",
            migrated_count,
            failures.len(),
            failures.join("\n")
        ));
    }

    Ok(migrated_count)
}

/// 递归复制 `src` 到 `dst`，每复制成功一个文件就删除源文件，最后清理空的源目录。
fn migrate_dir_tree(src: &Path, dst: &Path) -> Result<usize, String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("创建目标目录 {} 失败: {}", dst.display(), e))?;
    let mut count = 0usize;
    let mut stack = vec![src.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let rel = dir.strip_prefix(src).map_err(|e| e.to_string())?;
        let target_dir = dst.join(rel);
        fs::create_dir_all(&target_dir)
            .map_err(|e| format!("创建目录 {} 失败: {}", target_dir.display(), e))?;
        let entries = fs::read_dir(&dir)
            .map_err(|e| format!("读取目录 {} 失败: {}", dir.display(), e))?;
        for entry in entries.flatten() {
            let p = entry.path();
            let dest = target_dir.join(entry.file_name());
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                fs::copy(&p, &dest).map_err(|e| format!("复制 {} 失败: {}", p.display(), e))?;
                fs::remove_file(&p).map_err(|e| format!("删除源文件 {} 失败: {}", p.display(), e))?;
                count += 1;
            }
        }
    }
    // 自底向上清理已经空了的源目录
    let mut all_dirs = Vec::new();
    let mut scan = vec![src.to_path_buf()];
    while let Some(d) = scan.pop() {
        all_dirs.push(d.clone());
        if let Ok(entries) = fs::read_dir(&d) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() {
                    scan.push(p);
                }
            }
        }
    }
    all_dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    for d in all_dirs {
        let _ = fs::remove_dir(&d);
    }
    Ok(count)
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
