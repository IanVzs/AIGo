// Copyright (c) 2026 IanVzs. All rights reserved.

//! 常用 SQL / Redis 片段的分类管理持久化：整棵分类树存在数据目录下的单个
//! `sql_snippets.json`，随数据目录迁移而迁移。前端拥有完整结构（分类 + 片段），
//! 后端只做整存整取，保持对前端 schema 的弱耦合。

use std::fs;
use std::path::PathBuf;

use super::config::get_data_dir;

macro_rules! log {
    ($msg:expr) => {
        println!("[SQL_STORE] {}", $msg);
    };
    ($fmt:expr, $($arg:tt)*) => {
        println!("[SQL_STORE] {}", format!($fmt, $($arg)*));
    };
}

fn snippets_file() -> PathBuf {
    let dir = get_data_dir();
    if !dir.exists() {
        let _ = fs::create_dir_all(&dir);
    }
    dir.join("sql_snippets.json")
}

/// 读取全部分类（文件不存在时返回空列表）。
#[tauri::command]
pub fn sql_snippets_load() -> Result<Vec<serde_json::Value>, String> {
    let path = snippets_file();
    if !path.exists() {
        return Ok(Vec::new());
    }
    match fs::read_to_string(&path) {
        Ok(content) => {
            let categories =
                serde_json::from_str::<Vec<serde_json::Value>>(&content).unwrap_or_default();
            log!("加载 {} 个分类", categories.len());
            Ok(categories)
        }
        Err(e) => Err(format!("读取 SQL 片段文件失败: {}", e)),
    }
}

/// 整存整个分类树（前端在内存里维护，每次变更后整体回写）。
/// 传入空列表等价于清空，会删除底层文件。
#[tauri::command]
pub fn sql_snippets_save(categories: Vec<serde_json::Value>) -> Result<(), String> {
    let path = snippets_file();
    if categories.is_empty() {
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("删除 SQL 片段文件失败: {}", e))?;
        }
        log!("分类树为空，已移除 SQL 片段文件");
        return Ok(());
    }
    let json = serde_json::to_string_pretty(&categories)
        .map_err(|e| format!("序列化 SQL 片段失败: {}", e))?;
    fs::write(&path, json).map_err(|e| format!("写入 SQL 片段文件失败: {}", e))?;
    log!("已保存 {} 个分类", categories.len());
    Ok(())
}
