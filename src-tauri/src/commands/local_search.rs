// Copyright (c) 2026 IanVzs. All rights reserved.

//! 本地搜索：为用户指定的目录建立「文件名 + 文本正文」索引。
//!
//! 存储落在数据目录 `local_search/` 下：
//! - `roots.json`：用户添加的搜索目录
//! - `index.redb`：redb 数据库（`files` 元数据表、`contents` 正文表、`meta` 表）
//!
//! 元数据全量缓存在内存里做快速过滤；正文按需从库里取，不常驻内存。
//! 语义 / OCR 等模型按「首次按需下载」策略留作后续迭代，这里不引入任何模型。
//!
//! 忽略规则（`.gitignore` 等）与文本抽取直接使用 `src-tauri/vendor/kensaku/`
//! 下从 yjid/kensaku（MIT）原样迁入的上游 crate `kensaku-vendor`；本文件只做适配层。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use super::config::get_data_dir;
use kensaku_vendor::indexer::extract::text as kensaku_text;
use kensaku_vendor::indexer::ignore::IgnoreSet;

/// 单个文本文件最多读取并索引的字节数（超出部分不检索）。
const MAX_CONTENT_BYTES: u64 = 256 * 1024;
/// 超过这个体积的文件只索引文件名，不读正文。
const MAX_INDEX_FILE_SIZE: u64 = 2 * 1024 * 1024;

/// 不进入的目录名（小写比较）。
const SKIP_DIRS: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    ".idea",
    ".vscode",
    ".next",
    ".nuxt",
    ".cache",
    "node_modules",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    "dist",
    "build",
    "$recycle.bin",
    "system volume information",
];

/// 参与正文索引的扩展名。
const TEXT_EXTS: &[&str] = &[
    "txt", "md", "markdown", "rst", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml",
    "xml", "html", "htm", "css", "scss", "less", "js", "jsx", "ts", "tsx", "mjs", "cjs", "vue",
    "svelte", "rs", "go", "py", "rb", "php", "java", "kt", "kts", "scala", "c", "h", "cc", "cpp",
    "hpp", "cs", "swift", "m", "mm", "sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "sql",
    "graphql", "proto", "ini", "cfg", "conf", "properties", "env", "lua", "r", "dart", "ex",
    "exs", "zig", "nim", "tex", "srt", "vtt", "asc",
];

const TEXT_FILE_NAMES: &[&str] = &["makefile", "dockerfile", "readme", "license", ".gitignore"];

const FILES: TableDefinition<&str, &[u8]> = TableDefinition::new("files");
const CONTENTS: TableDefinition<&str, &[u8]> = TableDefinition::new("contents");
const META: TableDefinition<&str, &str> = TableDefinition::new("meta");

static SCANNING: AtomicBool = AtomicBool::new(false);
static SCAN_SEEN: AtomicU64 = AtomicU64::new(0);
static SCAN_INDEXED: AtomicU64 = AtomicU64::new(0);

/// 本地搜索索引路径配置（`<数据目录>/local_search_config.json`）。
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct LocalSearchConfig {
    /// 索引目录；为空时回退到 `<数据目录>/local_search`
    #[serde(default)]
    pub index_dir: String,
}

fn config_file() -> PathBuf {
    get_data_dir().join("local_search_config.json")
}

fn load_index_config() -> LocalSearchConfig {
    fs::read_to_string(config_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn store_dir() -> PathBuf {
    let cfg = load_index_config();
    let dir = cfg.index_dir.trim();
    if dir.is_empty() {
        get_data_dir().join("local_search")
    } else {
        PathBuf::from(dir)
    }
}

fn roots_file() -> PathBuf {
    store_dir().join("roots.json")
}

fn db_path() -> PathBuf {
    store_dir().join("index.redb")
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct RootsConfig {
    #[serde(default)]
    roots: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct FileMeta {
    root: String,
    name: String,
    dir: String,
    ext: String,
    size: u64,
    mtime: i64,
    has_content: bool,
}

struct CachedFile {
    path: String,
    path_lc: String,
    name_lc: String,
    meta: FileMeta,
}

struct Store {
    dir: PathBuf,
    db: Option<std::sync::Arc<Database>>,
    files: Vec<CachedFile>,
    loaded: bool,
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
    Mutex::new(Store {
        dir: PathBuf::new(),
        db: None,
        files: Vec::new(),
        loaded: false,
    })
});

#[derive(Serialize, Clone)]
pub struct SearchRoot {
    path: String,
    exists: bool,
    files: i64,
}

#[derive(Serialize, Clone)]
pub struct LocalSearchState {
    roots: Vec<SearchRoot>,
    indexed_files: i64,
    indexed_content: i64,
    last_scan_ms: i64,
    index_bytes: u64,
    scanning: bool,
    scan_seen: u64,
    scan_indexed: u64,
}

#[derive(Serialize)]
pub struct SearchHit {
    path: String,
    name: String,
    dir: String,
    ext: String,
    size: i64,
    mtime: i64,
    snippet: Option<String>,
    in_content: bool,
}

#[derive(Serialize)]
pub struct SearchPage {
    total: i64,
    items: Vec<SearchHit>,
    took_ms: u64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn mtime_secs(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 去掉 Windows canonicalize 产生的 `\\?\` 前缀，方便展示与比较。
fn normalize_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p.to_path_buf()
    }
}

fn path_text(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// 新建索引库时先把三张表建出来：redb 的读事务不会自动建表，
/// 未扫描前直接查询会报 `Table 'files' does not exist`。
fn ensure_tables(db: &Database) -> Result<(), String> {
    let wtxn = db
        .begin_write()
        .map_err(|e| format!("初始化索引库失败: {}", e))?;
    {
        wtxn.open_table(FILES)
            .map_err(|e| format!("初始化索引库失败: {}", e))?;
        wtxn.open_table(CONTENTS)
            .map_err(|e| format!("初始化索引库失败: {}", e))?;
        wtxn.open_table(META)
            .map_err(|e| format!("初始化索引库失败: {}", e))?;
    }
    wtxn.commit()
        .map_err(|e| format!("初始化索引库失败: {}", e))
}

/// 确保全局 Store 已绑定到当前数据目录，并返回已打开的数据库句柄。
/// 数据目录在运行期可能被迁移（set_data_directory），这里按目录变化自动重开。
fn with_store<T>(f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    let dir = store_dir();
    let mut guard = STORE
        .lock()
        .map_err(|_| "本地搜索状态锁异常".to_string())?;
    if guard.dir != dir || guard.db.is_none() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建索引目录失败: {}", e))?;
        let db = Database::create(db_path()).map_err(|e| format!("打开索引库失败: {}", e))?;
        ensure_tables(&db)?;
        guard.dir = dir;
        guard.db = Some(std::sync::Arc::new(db));
        guard.files.clear();
        guard.loaded = false;
    }
    f(&mut guard)
}

/// 确保元数据缓存已从库里加载。
fn ensure_loaded(store: &mut Store) -> Result<(), String> {
    if store.loaded {
        return Ok(());
    }
    let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;
    let rtxn = db.begin_read().map_err(|e| format!("读取索引失败: {}", e))?;
    let table = rtxn
        .open_table(FILES)
        .map_err(|e| format!("读取索引失败: {}", e))?;
    let mut files = Vec::new();
    for item in table
        .iter()
        .map_err(|e| format!("遍历索引失败: {}", e))?
        .flatten()
    {
        let path = item.0.value().to_string();
        let Ok(meta) = serde_json::from_slice::<FileMeta>(item.1.value()) else {
            continue;
        };
        files.push(CachedFile {
            path_lc: path.to_lowercase(),
            name_lc: meta.name.to_lowercase(),
            path,
            meta,
        });
    }
    drop(table);
    store.files = files;
    store.loaded = true;
    Ok(())
}

fn load_roots() -> Vec<String> {
    let raw = match fs::read_to_string(roots_file()) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let cfg: RootsConfig = serde_json::from_str(&raw).unwrap_or_default();
    let mut out: Vec<String> = Vec::new();
    for r in cfg.roots {
        if !out.iter().any(|x| same_path(x, &r)) {
            out.push(r);
        }
    }
    out
}

fn save_roots(roots: &[String]) -> Result<(), String> {
    fs::create_dir_all(store_dir()).map_err(|e| format!("创建索引目录失败: {}", e))?;
    let cfg = RootsConfig {
        roots: roots.to_vec(),
    };
    let json =
        serde_json::to_string_pretty(&cfg).map_err(|e| format!("序列化目录配置失败: {}", e))?;
    fs::write(roots_file(), json).map_err(|e| format!("写入目录配置失败: {}", e))
}

fn build_state() -> Result<LocalSearchState, String> {
    let roots = load_roots();
    with_store(|store| {
        ensure_loaded(store)?;
        let mut root_infos = Vec::new();
        for r in &roots {
            let files = store
                .files
                .iter()
                .filter(|f| same_path(&f.meta.root, r))
                .count() as i64;
            root_infos.push(SearchRoot {
                path: r.clone(),
                exists: Path::new(r).is_dir(),
                files,
            });
        }
        let indexed_files = store.files.len() as i64;
        let indexed_content = store.files.iter().filter(|f| f.meta.has_content).count() as i64;
        let index_bytes = fs::metadata(db_path()).map(|m| m.len()).unwrap_or(0);
        let last_scan_ms = {
            let db = store.db.clone();
            db.and_then(|db| {
                let rtxn = db.begin_read().ok()?;
                let table = rtxn.open_table(META).ok()?;
                let v = table.get("last_scan_ms").ok()??;
                v.value().parse::<i64>().ok()
            })
            .unwrap_or(0)
        };
        Ok(LocalSearchState {
            roots: root_infos,
            indexed_files,
            indexed_content,
            last_scan_ms,
            index_bytes,
            scanning: SCANNING.load(Ordering::Relaxed),
            scan_seen: SCAN_SEEN.load(Ordering::Relaxed),
            scan_indexed: SCAN_INDEXED.load(Ordering::Relaxed),
        })
    })
}

fn ext_of(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn is_text_file(name: &str, ext: &str) -> bool {
    if TEXT_EXTS.contains(&ext) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    TEXT_FILE_NAMES.contains(&lower.as_str())
}

fn extract_text(path: &Path, name: &str, ext: &str, size: u64) -> Option<String> {
    if size == 0 || size > MAX_INDEX_FILE_SIZE || !is_text_file(name, ext) {
        return None;
    }
    // 文本 / Markdown / RTF 抽取复用 kensaku 的实现（UTF-16 BOM、二进制判定、
    // Markdown 清理等，见 vendor/kensaku/indexer/extract/text.rs）。
    let text = kensaku_text::extract_text(path, MAX_CONTENT_BYTES as usize)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn scan_all() -> Result<LocalSearchState, String> {
    let roots = load_roots();
    with_store(|store| {
        ensure_loaded(store)?;
        let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;
        SCAN_SEEN.store(0, Ordering::Relaxed);
        SCAN_INDEXED.store(0, Ordering::Relaxed);

        // 已有条目：path -> (root, size, mtime)
        let existing: HashMap<String, (String, u64, i64)> = store
            .files
            .iter()
            .map(|f| {
                (
                    f.path.clone(),
                    (f.meta.root.clone(), f.meta.size, f.meta.mtime),
                )
            })
            .collect();

        let mut inserts: Vec<(String, FileMeta, Option<String>)> = Vec::new();
        let mut removals: Vec<String> = Vec::new();

        for root in &roots {
            let root_path = Path::new(root);
            if !root_path.is_dir() {
                continue;
            }
            let mut seen: HashSet<String> = HashSet::new();

            let walker = walkdir::WalkDir::new(root_path)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    if e.depth() == 0 {
                        return true;
                    }
                    let name = e.file_name().to_string_lossy().to_lowercase();
                    if name.starts_with('.') {
                        return false;
                    }
                    if e.file_type().is_dir() && SKIP_DIRS.contains(&name.as_str()) {
                        return false;
                    }
                    true
                });

            // kensaku 的忽略规则在遍历之后应用（与上游一致）：先收集目录与文件，
            // 再用 `.gitignore` / `.cursorignore` / `.kensakuignore` 过滤文件。
            let mut dirs: Vec<PathBuf> = Vec::new();
            let mut candidates: Vec<(PathBuf, fs::Metadata)> = Vec::new();
            for entry in walker.flatten() {
                if entry.file_type().is_dir() {
                    dirs.push(normalize_path(entry.path()));
                    continue;
                }
                if !entry.file_type().is_file() {
                    continue;
                }
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                candidates.push((normalize_path(entry.path()), metadata));
            }
            let ignore_set = IgnoreSet::from_directories(&dirs);

            for (path, metadata) in candidates {
                if ignore_set.is_ignored(&path, false) {
                    continue;
                }
                let ps = path_text(&path);
                if !seen.insert(ps.clone()) {
                    continue;
                }
                let size = metadata.len();
                let mtime = mtime_secs(&metadata);
                SCAN_SEEN.fetch_add(1, Ordering::Relaxed);

                if let Some((old_root, old_size, old_mtime)) = existing.get(&ps) {
                    if *old_size == size && *old_mtime == mtime && same_path(old_root, root) {
                        continue;
                    }
                }

                let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
                    continue;
                };
                let dir = path.parent().map(path_text).unwrap_or_default();
                let ext = ext_of(&name);
                let content = extract_text(&path, &name, &ext, size);
                let meta = FileMeta {
                    root: root.clone(),
                    name,
                    dir,
                    ext,
                    size,
                    mtime,
                    has_content: content.is_some(),
                };
                inserts.push((ps, meta, content));
                SCAN_INDEXED.fetch_add(1, Ordering::Relaxed);
            }

            // 清理该目录下已经不存在（或已被排除规则跳过）的文件
            for f in &store.files {
                if same_path(&f.meta.root, root) && !seen.contains(&f.path) {
                    removals.push(f.path.clone());
                }
            }
        }

        if !inserts.is_empty() || !removals.is_empty() {
            let wtxn = db.begin_write().map_err(|e| format!("写入索引失败: {}", e))?;
            {
                let mut files_tbl = wtxn
                    .open_table(FILES)
                    .map_err(|e| format!("写入索引失败: {}", e))?;
                let mut contents_tbl = wtxn
                    .open_table(CONTENTS)
                    .map_err(|e| format!("写入索引失败: {}", e))?;
                for (path, meta, content) in &inserts {
                    let meta_bytes = serde_json::to_vec(meta)
                        .map_err(|e| format!("序列化索引失败: {}", e))?;
                    files_tbl
                        .insert(path.as_str(), meta_bytes.as_slice())
                        .map_err(|e| format!("写入索引失败: {}", e))?;
                    match content {
                        Some(text) => {
                            let _ = contents_tbl.insert(path.as_str(), text.as_bytes());
                        }
                        None => {
                            let _ = contents_tbl.remove(path.as_str());
                        }
                    }
                }
                for path in &removals {
                    let _ = files_tbl.remove(path.as_str());
                    let _ = contents_tbl.remove(path.as_str());
                }
            }
            wtxn.commit().map_err(|e| format!("提交索引失败: {}", e))?;
        }

        {
            let wtxn = db.begin_write().map_err(|e| format!("写入索引失败: {}", e))?;
            {
                let mut meta_tbl = wtxn
                    .open_table(META)
                    .map_err(|e| format!("写入索引失败: {}", e))?;
                let _ = meta_tbl.insert("last_scan_ms", now_ms().to_string().as_str());
            }
            wtxn.commit().map_err(|e| format!("提交索引失败: {}", e))?;
        }

        // 失效内存缓存，下一次读取重新加载
        store.files.clear();
        store.loaded = false;
        Ok(())
    })?;

    build_state()
}

fn find_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> Option<usize> {
    if needle_lower.is_empty() || needle_lower.len() > haystack.len() {
        return None;
    }
    let first = needle_lower[0];
    let first_upper = first.to_ascii_uppercase();
    let last_start = haystack.len() - needle_lower.len();
    let mut i = 0;
    while i <= last_start {
        let b = haystack[i];
        if b == first || b == first_upper {
            let mut ok = true;
            for j in 1..needle_lower.len() {
                if haystack[i + j].to_ascii_lowercase() != needle_lower[j] {
                    ok = false;
                    break;
                }
            }
            if ok {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn find_char_pos(content: &str, q: &str) -> Option<usize> {
    let chars: Vec<char> = content.chars().collect();
    let lowered: Vec<char> = content.chars().flat_map(|c| c.to_lowercase()).collect();
    let qchars: Vec<char> = q.chars().flat_map(|c| c.to_lowercase()).collect();
    if qchars.is_empty() {
        return None;
    }
    if lowered.len() == chars.len() {
        if qchars.len() > lowered.len() {
            return None;
        }
        lowered
            .windows(qchars.len())
            .position(|w| w == qchars.as_slice())
    } else {
        content
            .to_lowercase()
            .find(q)
            .map(|_| 0)
    }
}

fn make_snippet(content: &str, q: &str) -> Option<String> {
    let pos = find_char_pos(content, q)?;
    let chars: Vec<char> = content.chars().collect();
    let radius = 48usize;
    let start = pos.saturating_sub(radius);
    let end = (pos + q.chars().count() + radius).min(chars.len());
    let raw: String = chars[start..end].iter().collect();
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(&collapsed);
    if end < chars.len() {
        out.push('…');
    }
    Some(out)
}

#[tauri::command]
pub fn local_search_get_config() -> LocalSearchConfig {
    load_index_config()
}

#[tauri::command]
pub fn local_search_set_index_dir(path: String) -> Result<LocalSearchConfig, String> {
    let cfg = LocalSearchConfig {
        index_dir: path.trim().to_string(),
    };
    let file = config_file();
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {}", e))?;
    }
    let json =
        serde_json::to_string_pretty(&cfg).map_err(|e| format!("序列化配置失败: {}", e))?;
    fs::write(&file, json).map_err(|e| format!("写入配置失败: {}", e))?;
    // 释放旧目录的库句柄，下一次操作会按新目录重新打开（新目录里已有索引会直接复用）。
    if let Ok(mut guard) = STORE.lock() {
        guard.dir = PathBuf::new();
        guard.db = None;
        guard.files.clear();
        guard.loaded = false;
    }
    Ok(cfg)
}

#[tauri::command]
pub fn local_search_state() -> Result<LocalSearchState, String> {
    build_state()
}

#[tauri::command]
pub fn local_search_add_root(path: String) -> Result<LocalSearchState, String> {
    let raw = PathBuf::from(path.trim());
    if !raw.is_dir() {
        return Err(format!("目录不存在：{}", raw.display()));
    }
    let canon = normalize_path(&fs::canonicalize(&raw).map_err(|e| format!("解析目录失败: {}", e))?);
    let canon_text = path_text(&canon);

    let mut roots = load_roots();
    // 已被已有目录包含则忽略；新目录是旧目录的父级则替换旧目录。
    if roots
        .iter()
        .any(|r| same_path(r, &canon_text) || canon.starts_with(Path::new(r)))
    {
        return build_state();
    }
    roots.retain(|r| !Path::new(r).starts_with(&canon));
    roots.push(canon_text);
    save_roots(&roots)?;
    build_state()
}

#[tauri::command]
pub fn local_search_remove_root(path: String) -> Result<LocalSearchState, String> {
    let mut roots = load_roots();
    let before = roots.len();
    roots.retain(|r| !same_path(r, &path));
    if roots.len() != before {
        save_roots(&roots)?;
    }
    with_store(|store| {
        ensure_loaded(store)?;
        let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;
        let targets: Vec<String> = store
            .files
            .iter()
            .filter(|f| same_path(&f.meta.root, &path))
            .map(|f| f.path.clone())
            .collect();
        if !targets.is_empty() {
            let wtxn = db.begin_write().map_err(|e| format!("清理目录索引失败: {}", e))?;
            {
                let mut files_tbl = wtxn
                    .open_table(FILES)
                    .map_err(|e| format!("清理目录索引失败: {}", e))?;
                let mut contents_tbl = wtxn
                    .open_table(CONTENTS)
                    .map_err(|e| format!("清理目录索引失败: {}", e))?;
                for p in &targets {
                    let _ = files_tbl.remove(p.as_str());
                    let _ = contents_tbl.remove(p.as_str());
                }
            }
            wtxn.commit().map_err(|e| format!("清理目录索引失败: {}", e))?;
            store.files.clear();
            store.loaded = false;
        }
        Ok(())
    })?;
    build_state()
}

#[tauri::command]
pub async fn local_search_pick_root(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx.await.map_err(|e| format!("目录对话框异常: {}", e))?;
    match picked {
        Some(fp) => {
            let p = fp.into_path().map_err(|e| format!("路径解析失败: {}", e))?;
            Ok(Some(path_text(&normalize_path(&p))))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn local_search_scan() -> Result<LocalSearchState, String> {
    if SCANNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("正在扫描中，请稍候".into());
    }
    SCAN_SEEN.store(0, Ordering::Relaxed);
    SCAN_INDEXED.store(0, Ordering::Relaxed);
    let res = tokio::task::spawn_blocking(scan_all).await;
    SCANNING.store(false, Ordering::SeqCst);
    match res {
        Ok(r) => r,
        Err(e) => Err(format!("扫描任务异常: {}", e)),
    }
}

#[tauri::command]
pub async fn local_search_query(
    query: String,
    mode: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchPage, String> {
    tokio::task::spawn_blocking(move || run_query(query, mode, limit, offset))
        .await
        .map_err(|e| format!("查询任务异常: {}", e))?
}

fn run_query(
    query: String,
    mode: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchPage, String> {
    let started = Instant::now();
    let q_orig = query.trim().to_string();
    let q = q_orig.to_lowercase();
    let q_bytes = q.as_bytes();
    let limit = limit.unwrap_or(50).clamp(1, 200) as usize;
    let offset = offset.unwrap_or(0) as usize;
    let mode = mode.as_deref().unwrap_or("all");

    let page = with_store(|store| {
        ensure_loaded(store)?;
        let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;

        if q.is_empty() {
            let mut order: Vec<usize> = (0..store.files.len()).collect();
            order.sort_by(|&a, &b| store.files[b].meta.mtime.cmp(&store.files[a].meta.mtime));
            let total = order.len() as i64;
            let items = order
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|i| hit_from(&store.files[i], None, false))
                .collect();
            return Ok(SearchPage {
                total,
                items,
                took_ms: started.elapsed().as_millis() as u64,
            });
        }

        let check_content = mode != "name";
        let rtxn = db.begin_read().map_err(|e| format!("读取索引失败: {}", e))?;
        let contents_tbl = if check_content {
            Some(
                rtxn
                    .open_table(CONTENTS)
                    .map_err(|e| format!("读取索引失败: {}", e))?,
            )
        } else {
            None
        };

        // (rank, in_content, mtime, index)
        let mut matched: Vec<(u8, bool, i64, usize)> = Vec::new();
        for (idx, f) in store.files.iter().enumerate() {
            let name_hit = mode != "content" && f.name_lc.contains(&q);
            let path_hit = mode != "content" && f.path_lc.contains(&q);
            let mut content_hit = false;
            if check_content && f.meta.has_content {
                if let Some(tbl) = &contents_tbl {
                    if let Ok(Some(val)) = tbl.get(f.path.as_str()) {
                        let bytes = val.value();
                        content_hit = find_ascii_ci(bytes, q_bytes).is_some()
                            || (!q_orig.is_empty() && q_orig != q && find_ascii_ci(bytes, q_orig.as_bytes()).is_some());
                    }
                }
            }
            if !(name_hit || path_hit || content_hit) {
                continue;
            }
            let rank = if name_hit && f.name_lc == q {
                0
            } else if name_hit && f.name_lc.starts_with(&q) {
                1
            } else if name_hit {
                2
            } else if path_hit {
                3
            } else {
                4
            };
            matched.push((rank, content_hit, f.meta.mtime, idx));
        }
        matched.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| store.files[a.3].meta.name.cmp(&store.files[b.3].meta.name))
        });

        let total = matched.len() as i64;
        let mut items = Vec::new();
        for (_, content_hit, _, idx) in matched.into_iter().skip(offset).take(limit) {
            let f = &store.files[idx];
            let snippet = if content_hit {
                contents_tbl.as_ref().and_then(|tbl| {
                    tbl.get(f.path.as_str())
                        .ok()
                        .flatten()
                        .map(|v| String::from_utf8_lossy(v.value()).to_string())
                        .and_then(|text: String| make_snippet(&text, &q))
                })
            } else {
                None
            };
            let mut hit = hit_from(f, snippet, content_hit);
            hit.in_content = content_hit;
            items.push(hit);
        }
        Ok(SearchPage {
            total,
            items,
            took_ms: started.elapsed().as_millis() as u64,
        })
    })?;
    Ok(page)
}

fn hit_from(f: &CachedFile, snippet: Option<String>, in_content: bool) -> SearchHit {
    SearchHit {
        path: f.path.clone(),
        name: f.meta.name.clone(),
        dir: f.meta.dir.clone(),
        ext: f.meta.ext.clone(),
        size: f.meta.size as i64,
        mtime: f.meta.mtime,
        snippet,
        in_content,
    }
}

#[tauri::command]
pub fn local_search_open(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| format!("打开文件失败: {}", e))
}

#[tauri::command]
pub fn local_search_reveal(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(Path::new(&path))
        .map_err(|e| format!("定位文件失败: {}", e))
}
