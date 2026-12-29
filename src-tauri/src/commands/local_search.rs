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
use std::sync::{Arc, LazyLock, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use redb::{Database, Durability, ReadableDatabase, ReadableTable, TableDefinition};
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
    "env",
    "dist",
    "build",
    "out",
    "vendor",
    "pods",
    "lost+found",
    "$recycle.bin",
    "system volume information",
    "$sysreset",
    "$winreagent",
    "$windows.~bt",
    "$windows.~ws",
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

/// 默认不进入的敏感目录（隐藏目录已由 `.` 前缀规则跳过，这里补非点开头的）。
const SENSITIVE_NAMES: &[&str] = &["1password", "bitwarden", "keepass", "keepassxc"];

const FILES: TableDefinition<&str, &[u8]> = TableDefinition::new("files");
const CONTENTS: TableDefinition<&str, &[u8]> = TableDefinition::new("contents");
const META: TableDefinition<&str, &str> = TableDefinition::new("meta");

static SCANNING: AtomicBool = AtomicBool::new(false);
static CANCEL_SCAN: AtomicBool = AtomicBool::new(false);
static SCAN_SEEN: AtomicU64 = AtomicU64::new(0);
static SCAN_INDEXED: AtomicU64 = AtomicU64::new(0);

/// 本地搜索操作闸门：普通扫描/查询/状态读取持读锁；数据目录迁移持写锁，
/// 迁移期间独占本地搜索，确保索引库句柄能被真正关闭、不会有写入落进被搬走的库。
static OP_GATE: LazyLock<RwLock<()>> = LazyLock::new(|| RwLock::new(()));

fn search_read_guard() -> Result<RwLockReadGuard<'static, ()>, String> {
    OP_GATE
        .read()
        .map_err(|_| "本地搜索状态锁异常".to_string())
}

/// 数据目录迁移期间持有：独占本地搜索并保持索引库关闭，Drop 后恢复正常操作
/// （下一次操作会按 `store_dir()` 自动重新打开索引库）。
pub struct LocalSearchMigrationGuard {
    _write: RwLockWriteGuard<'static, ()>,
}

/// 仅供数据目录迁移调用：等待在途查询/状态读取结束后取得独占权，
/// 拒绝迁移正在进行的扫描，并关闭 `index.redb` 句柄。
pub fn suspend_for_data_migration() -> Result<LocalSearchMigrationGuard, String> {
    if SCANNING.load(Ordering::SeqCst) {
        return Err(
            "本地搜索正在扫描索引，请等待扫描完成或取消扫描后再迁移数据目录".to_string(),
        );
    }
    let write = OP_GATE
        .write()
        .map_err(|_| "本地搜索状态锁异常".to_string())?;
    // 等锁期间可能有扫描刚启动并卡在读锁上，拿到写锁后再确认一次。
    if SCANNING.load(Ordering::SeqCst) {
        return Err(
            "本地搜索正在扫描索引，请等待扫描完成或取消扫描后再迁移数据目录".to_string(),
        );
    }
    let mut store = STORE
        .lock()
        .map_err(|_| "本地搜索状态锁异常".to_string())?;
    // 已持写锁：不存在在途查询持有的 Arc<Database>，这里 drop 的就是最后一个句柄。
    store.db = None;
    store.dir = PathBuf::new();
    store.files = Arc::new(Vec::new());
    store.root_names.clear();
    store.loaded = false;
    drop(store);
    Ok(LocalSearchMigrationGuard { _write: write })
}

/// 每批写入索引的文件数：分批提交避免长事务，也避免一次性处理整盘时内存/锁时间暴涨。
const SCAN_BATCH: usize = 500;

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
    size: u64,
    mtime: i64,
    has_content: bool,
}

/// 内存缓存条目（百万级文件时要尽量小）：name / dir / ext 都从 path 现算，
/// root 用 `Store.root_names` 的下标做 intern。
struct CachedFile {
    path: String,
    path_lc: String,
    name_lc: String,
    root_idx: usize,
    size: u64,
    mtime: i64,
    has_content: bool,
}

struct Store {
    dir: PathBuf,
    db: Option<Arc<Database>>,
    files: Arc<Vec<CachedFile>>,
    root_names: Vec<String>,
    loaded: bool,
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
    Mutex::new(Store {
        dir: PathBuf::new(),
        db: None,
        files: Arc::new(Vec::new()),
        root_names: Vec::new(),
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
        guard.files = Arc::new(Vec::new());
        guard.root_names.clear();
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
    let mut root_names: Vec<String> = Vec::new();
    for item in table
        .iter()
        .map_err(|e| format!("遍历索引失败: {}", e))?
        .flatten()
    {
        let path = item.0.value().to_string();
        let Ok(meta) = serde_json::from_slice::<FileMeta>(item.1.value()) else {
            continue;
        };
        let root_idx = match root_names.iter().position(|r| *r == meta.root) {
            Some(i) => i,
            None => {
                root_names.push(meta.root);
                root_names.len() - 1
            }
        };
        let name = Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        files.push(CachedFile {
            name_lc: name.to_lowercase(),
            path_lc: path.to_lowercase(),
            path,
            root_idx,
            size: meta.size,
            mtime: meta.mtime,
            has_content: meta.has_content,
        });
    }
    drop(table);
    store.files = Arc::new(files);
    store.root_names = root_names;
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
                .filter(|f| {
                    store
                        .root_names
                        .get(f.root_idx)
                        .map(|name| same_path(name, r))
                        .unwrap_or(false)
                })
                .count() as i64;
            root_infos.push(SearchRoot {
                path: r.clone(),
                exists: Path::new(r).is_dir(),
                files,
            });
        }
        let indexed_files = store.files.len() as i64;
        let indexed_content = store.files.iter().filter(|f| f.has_content).count() as i64;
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

fn is_sensitive_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".env" || lower.starts_with(".env.") || SENSITIVE_NAMES.contains(&lower.as_str())
}

// ---------------------------------------------------------------------------
// 整盘 / 大目录保护：裁剪策略沿用 kensaku `indexer/walker.rs` 的 volume-root、
// system-data、cloud-placeholder 规则（MIT），并额外排除 aigo 自己的数据目录。
// ---------------------------------------------------------------------------

fn home_dir() -> Option<PathBuf> {
    dirs::home_dir()
}

#[cfg(windows)]
fn is_volume_root(path: &Path) -> bool {
    use std::path::Component;
    let mut components = path.components();
    matches!(components.next(), Some(Component::Prefix(_)))
        && matches!(components.next(), Some(Component::RootDir))
        && components.next().is_none()
}

#[cfg(target_os = "linux")]
fn is_volume_root(path: &Path) -> bool {
    use std::path::Component;
    let mut components = path.components();
    matches!(components.next(), Some(Component::RootDir)) && components.next().is_none()
}

#[cfg(not(any(windows, target_os = "linux")))]
fn is_volume_root(_path: &Path) -> bool {
    false
}

fn system_data_dirs() -> Vec<PathBuf> {
    let Some(home) = home_dir() else {
        return Vec::new();
    };
    if cfg!(windows) {
        // AppData 不跳过（按用户要求整盘也要能索引），只跳过 Phone Link 的在线手机目录
        vec![home.join("CrossDevice")]
    } else if cfg!(target_os = "macos") {
        vec![home.join("Library")]
    } else {
        Vec::new()
    }
}

/// 跨平台兼容的路径包含判断（Windows 下大小写不敏感）。
fn path_within(path: &Path, dir: &Path) -> bool {
    if cfg!(windows) {
        let p = path.to_string_lossy().to_lowercase();
        let d = dir.to_string_lossy().to_lowercase();
        let d = d.trim_end_matches(['\\', '/']);
        p == d || p.starts_with(&format!("{}\\", d)) || p.starts_with(&format!("{}/", d))
    } else {
        path.starts_with(dir)
    }
}

fn starts_with_any(path: &Path, prunes: &[PathBuf]) -> bool {
    prunes.iter().any(|dir| path_within(path, dir))
}

/// 计算扫描时必须跳过的目录集合。
fn prune_roots_for(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut prunes: Vec<PathBuf> = Vec::new();
    let explicitly_wanted = |dir: &Path| roots.iter().any(|root| path_within(root, dir));

    // 系统应用数据目录（Windows: CrossDevice；macOS: ~/Library）
    // 注意：Windows 的 AppData、Program Files (x86)、aigo 自身数据/索引目录都不跳过。
    for dir in system_data_dirs() {
        if !explicitly_wanted(&dir) {
            prunes.push(dir);
        }
    }

    // 整盘根（C:\ 等）时跳过真正的 Windows 系统树，避免 WinSxS / 回收站 / 恢复分区式目录
    #[cfg(windows)]
    {
        for root in roots.iter().filter(|root| is_volume_root(root)) {
            for name in [
                "Windows",
                "Program Files",
                "ProgramData",
                "$Recycle.Bin",
                "System Volume Information",
                "Recovery",
                "PerfLogs",
                "$WinREAgent",
                "$SysReset",
            ] {
                let dir = root.join(name);
                if !explicitly_wanted(&dir) {
                    prunes.push(dir);
                }
            }
        }
    }

    // Linux：整盘根 `/` 时跳过伪文件系统（/proc /sys /dev /run）与系统启动、
    // 恢复目录，避免扫描虚拟文件系统条目或卡在设备/内核接口上。
    #[cfg(target_os = "linux")]
    {
        for root in roots.iter().filter(|root| is_volume_root(root)) {
            for name in ["proc", "sys", "dev", "run", "boot", "lost+found"] {
                let dir = root.join(name);
                if !explicitly_wanted(&dir) {
                    prunes.push(dir);
                }
            }
        }
    }

    prunes.sort();
    prunes.dedup();
    prunes
}

/// 云盘占位文件：读内容会触发下载（OneDrive 等），只索引名字不读正文。
#[cfg(windows)]
fn is_cloud_placeholder(_path: &Path, meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
    meta.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(target_os = "macos")]
fn is_cloud_placeholder(_path: &Path, meta: &fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    meta.st_flags() & SF_DATALESS != 0
}

/// Linux 没有 Windows `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / macOS
/// `SF_DATALESS` 那样统一的逐文件「云端占位」属性，无法判断某个文件是否仅
/// 在云端。退而识别挂载类型：FUSE（rclone / sshfs / gvfs / s3fs 等）与常见
/// 网络文件系统上的文件，读取正文可能触发远端拉取或长时间阻塞，统一按占位
/// 文件处理——只索引文件名与元数据，不读正文。
#[cfg(target_os = "linux")]
fn is_cloud_placeholder(path: &Path, _meta: &fs::Metadata) -> bool {
    match statfs_magic(path) {
        Some(magic) => is_remote_fs_magic(magic),
        // statfs 失败（路径刚被删除、权限异常等）时保守地不读正文。
        None => true,
    }
}

/// 取路径所在挂载的文件系统魔数；`statfs` 失败返回 `None`。
#[cfg(target_os = "linux")]
fn statfs_magic(path: &Path) -> Option<u32> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `c_path` 是以 NUL 结尾的有效 C 字符串，`buf` 在调用期间可写；
    // `statfs` 成功时初始化整个结构体。
    let mut buf = std::mem::MaybeUninit::<libc::statfs>::uninit();
    let rc = unsafe { libc::statfs(c_path.as_ptr(), buf.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    // SAFETY: `rc == 0` 表示内核已写入完整的 `statfs` 结构。
    let buf = unsafe { buf.assume_init() };
    Some(buf.f_type as u32)
}

/// 这些文件系统属于远端 / 用户态挂载，读取正文可能触发网络请求或阻塞。
#[cfg(target_os = "linux")]
fn is_remote_fs_magic(magic: u32) -> bool {
    // 数值取自 Linux UAPI `include/uapi/linux/magic.h`（libc 未全部导出）。
    const FUSE_SUPER_MAGIC: u32 = 0x6573_5546;
    const CIFS_MAGIC_NUMBER: u32 = 0xFF53_4D42;
    const SMB2_MAGIC_NUMBER: u32 = 0xFE53_4D42;
    const SMB_SUPER_MAGIC: u32 = 0x0000_517B;
    const NFS_SUPER_MAGIC: u32 = 0x0000_6969;
    const AFS_SUPER_MAGIC: u32 = 0x5346_414F;
    const CODA_SUPER_MAGIC: u32 = 0x7375_7245;
    const NCP_SUPER_MAGIC: u32 = 0x0000_564C;
    const NINE_P_SUPER_MAGIC: u32 = 0x0102_1997;
    const CEPH_SUPER_MAGIC: u32 = 0x00C3_6400;
    const VBOXSF_SUPER_MAGIC: u32 = 0x786F_4256;
    const GLUSTERFS_SUPER_MAGIC: u32 = 0x5265_4973;
    matches!(
        magic,
        FUSE_SUPER_MAGIC
            | CIFS_MAGIC_NUMBER
            | SMB2_MAGIC_NUMBER
            | SMB_SUPER_MAGIC
            | NFS_SUPER_MAGIC
            | AFS_SUPER_MAGIC
            | CODA_SUPER_MAGIC
            | NCP_SUPER_MAGIC
            | NINE_P_SUPER_MAGIC
            | CEPH_SUPER_MAGIC
            | VBOXSF_SUPER_MAGIC
            | GLUSTERFS_SUPER_MAGIC
    )
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn is_cloud_placeholder(_path: &Path, _meta: &fs::Metadata) -> bool {
    false
}

/// 云盘在线目录：列目录会触发拉取，直接不进入。
#[cfg(windows)]
fn is_unpopulated_cloud_dir(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
    const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
    meta.is_dir()
        && meta.file_attributes()
            & (FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
            != 0
}

#[cfg(target_os = "macos")]
fn is_unpopulated_cloud_dir(meta: &fs::Metadata) -> bool {
    // macOS 的占位判断只看 metadata，不依赖路径。
    meta.is_dir() && is_cloud_placeholder(Path::new(""), meta)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn is_unpopulated_cloud_dir(_meta: &fs::Metadata) -> bool {
    false
}

fn flush_batch(
    db: &Database,
    batch: &mut Vec<(String, FileMeta, Option<String>)>,
    active_roots: &[String],
    durability: Durability,
) -> Result<(), String> {
    if batch.is_empty() {
        return Ok(());
    }
    let mut wtxn = db
        .begin_write()
        .map_err(|e| format!("写入索引失败: {}", e))?;
    let _ = wtxn.set_durability(durability);
    {
        let mut files_tbl = wtxn
            .open_table(FILES)
            .map_err(|e| format!("写入索引失败: {}", e))?;
        let mut contents_tbl = wtxn
            .open_table(CONTENTS)
            .map_err(|e| format!("写入索引失败: {}", e))?;
        for (path, meta, content) in batch.drain(..) {
            if !active_roots.iter().any(|r| same_path(r, &meta.root)) {
                continue;
            }
            let meta_bytes =
                serde_json::to_vec(&meta).map_err(|e| format!("序列化索引失败: {}", e))?;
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
    }
    wtxn.commit().map_err(|e| format!("提交索引失败: {}", e))
}

struct WalkFile {
    path: PathBuf,
    size: u64,
    mtime: i64,
    cloud: bool,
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

struct Pending {
    path: PathBuf,
    ps: String,
    name: String,
    ext: String,
    size: u64,
    mtime: i64,
    cloud: bool,
}

/// 并行抽取一批文件正文并写入索引（Durability::None，最后统一 Immediate 提交）。
fn process_batch(
    db: &Database,
    root: &str,
    pending: &mut Vec<Pending>,
    active_roots: &[String],
) -> Result<(), String> {
    if pending.is_empty() {
        return Ok(());
    }
    let raws: Vec<Option<String>> = pending
        .par_iter()
        .map(|p| {
            if p.cloud {
                None
            } else {
                extract_text(&p.path, &p.name, &p.ext, p.size)
            }
        })
        .collect();
    let mut batch: Vec<(String, FileMeta, Option<String>)> = Vec::with_capacity(pending.len());
    for (p, content) in pending.drain(..).zip(raws) {
        batch.push((
            p.ps,
            FileMeta {
                root: root.to_string(),
                size: p.size,
                mtime: p.mtime,
                has_content: content.is_some(),
            },
            content,
        ));
    }
    SCAN_INDEXED.fetch_add(batch.len() as u64, Ordering::Relaxed);
    flush_batch(db, &mut batch, active_roots, Durability::None)
}

fn scan_all() -> Result<LocalSearchState, String> {
    // 整个扫描期间持读锁：数据目录迁移必须等扫描结束（或直接拒绝），
    // 不能搬走一个正在被写入的索引库。
    let _gate = search_read_guard()?;
    let roots = load_roots();
    SCAN_SEEN.store(0, Ordering::Relaxed);
    SCAN_INDEXED.store(0, Ordering::Relaxed);

    // 1) 已有条目快照 + 数据库句柄（短暂持锁）
    //    path -> (root_idx, size, mtime)；扫描时逐个 remove，剩下的就是已删除文件。
    let (mut existing, root_names, db): (
        HashMap<String, (usize, u64, i64)>,
        Vec<String>,
        Arc<Database>,
    ) = with_store(|store| {
        ensure_loaded(store)?;
        let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;
        let snap = store
            .files
            .iter()
            .map(|f| (f.path.clone(), (f.root_idx, f.size, f.mtime)))
            .collect();
        Ok((snap, store.root_names.clone(), db))
    })?;

    let root_paths: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
    let prunes: Arc<Vec<PathBuf>> = Arc::new(prune_roots_for(&root_paths));
    let excluded_set: Arc<HashSet<String>> =
        Arc::new(SKIP_DIRS.iter().map(|s| s.to_string()).collect());
    let mut removals: Vec<String> = Vec::new();
    let mut cancelled = false;

    'roots: for root in &roots {
        let root_path = Path::new(root);
        if !root_path.is_dir() {
            continue;
        }
        let root_idx_opt = root_names.iter().position(|r| same_path(r, root));

        // 2a) jwalk 并行遍历（只走一遍）：剪枝在 process_read_dir 里完成，
        //     同时收集目录（给 kensaku 的 IgnoreSet 用）与文件元数据。
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut walk_files: Vec<WalkFile> = Vec::new();
        let walker = jwalk::WalkDir::new(root_path)
            .follow_links(false)
            .skip_hidden(true)
            .process_read_dir({
                let prunes_cb = prunes.clone();
                let excluded_cb = excluded_set.clone();
                move |_depth, _path, _read_dir_state, children| {
                    children.retain(|child| {
                        let Ok(entry) = child else { return true };
                        if starts_with_any(&entry.path(), &prunes_cb) {
                            return false;
                        }
                        let name = entry.file_name.to_string_lossy().to_string();
                        if name.starts_with('.') {
                            return false;
                        }
                        let lower = name.to_lowercase();
                        if is_sensitive_name(&lower) {
                            return false;
                        }
                        if entry.file_type.is_dir() && excluded_cb.contains(&lower) {
                            return false;
                        }
                        true
                    });
                    // 云盘在线目录：保留条目但不进入（列目录会触发下载）
                    for child in children.iter_mut().flatten() {
                        if child.file_type.is_dir() {
                            if let Ok(meta) = child.metadata() {
                                if is_unpopulated_cloud_dir(&meta) {
                                    child.read_children = None;
                                }
                            }
                        }
                    }
                }
            });
        for entry_res in walker {
            if CANCEL_SCAN.load(Ordering::Relaxed) {
                cancelled = true;
                break 'roots;
            }
            let Ok(entry) = entry_res else { continue };
            let path = normalize_path(&entry.path());
            if entry.file_type().is_dir() {
                dirs.push(path);
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let cloud = is_cloud_placeholder(&path, &meta);
            walk_files.push(WalkFile {
                path,
                size: meta.len(),
                mtime: mtime_secs(&meta),
                cloud,
            });
        }
        let ignore_set = IgnoreSet::from_directories(&dirs);
        drop(dirs);

        // 2b) 过滤 + 批量并行抽取 + 分批写库（不持 STORE 锁）
        let mut pending: Vec<Pending> = Vec::new();
        let mut completed = true;

        for wf in walk_files {
            if CANCEL_SCAN.load(Ordering::Relaxed) {
                cancelled = true;
                completed = false;
                break;
            }
            if ignore_set.is_ignored(&wf.path, false) {
                continue;
            }
            let ps = path_text(&wf.path);
            SCAN_SEEN.fetch_add(1, Ordering::Relaxed);

            if let Some((old_root_idx, old_size, old_mtime)) = existing.remove(&ps) {
                let same_root = root_idx_opt.map(|i| i == old_root_idx).unwrap_or(false);
                if same_root && old_size == wf.size && old_mtime == wf.mtime {
                    continue;
                }
            } else if root_idx_opt.is_some() {
                // 新文件：现有索引里没有，正常加入
            }

            let Some(name) = wf.path.file_name().map(|n| n.to_string_lossy().to_string()) else {
                continue;
            };
            let ext = ext_of(&name);
            pending.push(Pending {
                path: wf.path,
                ps,
                name,
                ext,
                size: wf.size,
                mtime: wf.mtime,
                cloud: wf.cloud,
            });
            if pending.len() >= SCAN_BATCH {
                let active = load_roots();
                process_batch(&db, root, &mut pending, &active)?;
            }
        }

        let active = load_roots();
        let root_still_active = active.iter().any(|r| same_path(r, root));
        if root_still_active {
            process_batch(&db, root, &mut pending, &active)?;
        } else {
            pending.clear();
        }

        // 只有完整跑完的目录才清理旧条目；取消扫描不删任何已有索引
        if completed && root_still_active {
            if let Some(ridx) = root_idx_opt {
                let stale: Vec<String> = existing
                    .iter()
                    .filter(|(_, (idx, _, _))| *idx == ridx)
                    .map(|(p, _)| p.clone())
                    .collect();
                for p in &stale {
                    existing.remove(p);
                }
                removals.extend(stale);
            }
        }
        if cancelled {
            break 'roots;
        }
    }

    // 3) 收尾：一次 Immediate 事务同时清理旧条目、记录扫描时间，并把前面
    //    Durability::None 的批次一并持久化（取消时也持久化已写入的部分）。
    let mut wtxn = db
        .begin_write()
        .map_err(|e| format!("写入索引失败: {}", e))?;
    let _ = wtxn.set_durability(Durability::Immediate);
    if !cancelled && !removals.is_empty() {
        let mut files_tbl = wtxn
            .open_table(FILES)
            .map_err(|e| format!("写入索引失败: {}", e))?;
        let mut contents_tbl = wtxn
            .open_table(CONTENTS)
            .map_err(|e| format!("写入索引失败: {}", e))?;
        for path in &removals {
            let _ = files_tbl.remove(path.as_str());
            let _ = contents_tbl.remove(path.as_str());
        }
    }
    if !cancelled {
        let mut meta_tbl = wtxn
            .open_table(META)
            .map_err(|e| format!("写入索引失败: {}", e))?;
        let _ = meta_tbl.insert("last_scan_ms", now_ms().to_string().as_str());
    }
    wtxn.commit().map_err(|e| format!("提交索引失败: {}", e))?;

    // 失效内存缓存，下一次读取重新加载
    if let Ok(mut store) = STORE.lock() {
        store.files = Arc::new(Vec::new());
        store.loaded = false;
    }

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
    let _gate = search_read_guard()?;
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
        guard.files = Arc::new(Vec::new());
        guard.root_names.clear();
        guard.loaded = false;
    }
    Ok(cfg)
}

#[tauri::command]
pub async fn local_search_state() -> Result<LocalSearchState, String> {
    // 用 async + spawn_blocking，避免同步命令占用主线程（扫描收尾写库时短暂持锁）
    tokio::task::spawn_blocking(|| {
        let _gate = search_read_guard()?;
        build_state()
    })
        .await
        .map_err(|e| format!("读取状态异常: {}", e))?
}

#[tauri::command]
pub fn local_search_add_root(path: String) -> Result<LocalSearchState, String> {
    let _gate = search_read_guard()?;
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
    let _gate = search_read_guard()?;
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
            .filter(|f| {
                store
                    .root_names
                    .get(f.root_idx)
                    .map(|r| same_path(r, &path))
                    .unwrap_or(false)
            })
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
            store.files = Arc::new(Vec::new());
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
    CANCEL_SCAN.store(false, Ordering::SeqCst);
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
pub fn local_search_cancel_scan() {
    if SCANNING.load(Ordering::SeqCst) {
        CANCEL_SCAN.store(true, Ordering::SeqCst);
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
    // 查询全程持读锁：内容匹配在锁外并行读库，期间索引库不能被迁移搬走。
    let _gate = search_read_guard()?;
    let started = Instant::now();
    let q_orig = query.trim().to_string();
    let q = q_orig.to_lowercase();
    let limit = limit.unwrap_or(50).clamp(1, 200) as usize;
    let offset = offset.unwrap_or(0) as usize;
    let mode = mode.as_deref().unwrap_or("all").to_string();

    // 只短暂持锁拿缓存快照（Arc）+ 数据库句柄，实际查询在锁外做
    let (files, db): (Arc<Vec<CachedFile>>, Arc<Database>) = with_store(|store| {
        ensure_loaded(store)?;
        let db = store.db.clone().ok_or_else(|| "索引库未打开".to_string())?;
        Ok((store.files.clone(), db))
    })?;

    if q.is_empty() {
        let mut order: Vec<usize> = (0..files.len()).collect();
        order.sort_by(|&a, &b| files[b].mtime.cmp(&files[a].mtime));
        let total = order.len() as i64;
        let items = order
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|i| hit_from(&files[i], None, false))
            .collect();
        return Ok(SearchPage {
            total,
            items,
            took_ms: started.elapsed().as_millis() as u64,
        });
    }

    let q_bytes = q.as_bytes();
    let q_orig_bytes = q_orig.as_bytes();
    let check_orig = q_orig != q && !q_orig.is_empty();
    let check_content = mode != "name";

    // 1) 文件名 / 路径匹配（纯内存遍历）
    let mut matched: Vec<(u8, bool, i64, usize)> = Vec::new();
    let mut name_matched: HashSet<usize> = HashSet::new();
    let name_enabled = mode != "content";
    let mut content_candidates: Vec<usize> = Vec::new();

    for (idx, f) in files.iter().enumerate() {
        let mut rank_opt = None;
        if name_enabled {
            let name_hit = f.name_lc.contains(&q);
            let path_hit = f.path_lc.contains(&q);
            if name_hit || path_hit {
                let rank = if name_hit && f.name_lc == q {
                    0
                } else if name_hit && f.name_lc.starts_with(&q) {
                    1
                } else if name_hit {
                    2
                } else {
                    3
                };
                rank_opt = Some(rank);
            }
        }
        if let Some(rank) = rank_opt {
            matched.push((rank, false, f.mtime, idx));
            name_matched.insert(idx);
        } else if check_content && f.has_content {
            content_candidates.push(idx);
        }
    }

    // 2) 正文匹配：分块并行，每块独立读事务，不占 STORE 锁
    if !content_candidates.is_empty() {
        let files_ref: &[CachedFile] = &files;
        let db_ref: &Database = &db;
        let hits: Vec<usize> = content_candidates
            .par_chunks(2048)
            .flat_map_iter(|chunk| {
                let mut local: Vec<usize> = Vec::new();
                if let Ok(rtxn) = db_ref.begin_read() {
                    if let Ok(tbl) = rtxn.open_table(CONTENTS) {
                        for &idx in chunk {
                            let path = files_ref[idx].path.as_str();
                            if let Ok(Some(val)) = tbl.get(path) {
                                let bytes = val.value();
                                let hit = find_ascii_ci(bytes, q_bytes).is_some()
                                    || (check_orig
                                        && find_ascii_ci(bytes, q_orig_bytes).is_some());
                                if hit {
                                    local.push(idx);
                                }
                            }
                        }
                    }
                }
                local.into_iter()
            })
            .collect();
        for idx in hits {
            if !name_matched.contains(&idx) {
                matched.push((4, true, files[idx].mtime, idx));
            }
        }
    }

    matched.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| files[a.3].name_lc.cmp(&files[b.3].name_lc))
    });

    let total = matched.len() as i64;
    let page_slice: Vec<(u8, bool, i64, usize)> =
        matched.into_iter().skip(offset).take(limit).collect();
    let need_snippet = page_slice.iter().any(|(_, in_content, _, _)| *in_content);
    let rtxn = if need_snippet {
        Some(
            db.begin_read()
                .map_err(|e| format!("读取索引失败: {}", e))?,
        )
    } else {
        None
    };
    let contents_tbl = match &rtxn {
        Some(txn) => Some(
            txn.open_table(CONTENTS)
                .map_err(|e| format!("读取索引失败: {}", e))?,
        ),
        None => None,
    };

    let mut items = Vec::with_capacity(page_slice.len());
    for (_, content_hit, _, idx) in page_slice {
        let f = &files[idx];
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
}

fn hit_from(f: &CachedFile, snippet: Option<String>, in_content: bool) -> SearchHit {
    let p = Path::new(&f.path);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let dir = p
        .parent()
        .map(|d| d.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = ext_of(&name);
    SearchHit {
        path: f.path.clone(),
        name,
        dir,
        ext,
        size: f.size as i64,
        mtime: f.mtime,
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
