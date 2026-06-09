// Copyright (c) 2026 IanVzs. All rights reserved.

//! 聊天会话持久化：所有对话存在数据目录下的单个 `chat_sessions.json`，
//! 随数据目录迁移而迁移。前端拥有会话的完整结构（id/title/messages/archived…），
//! 后端只按 `id` 做整存整取与 upsert / 删除，保持对前端 schema 的弱耦合。

use std::fs;
use std::path::PathBuf;

use super::config::get_data_dir;

macro_rules! log {
    ($msg:expr) => {
        println!("[CHAT] {}", $msg);
    };
    ($fmt:expr, $($arg:tt)*) => {
        println!("[CHAT] {}", format!($fmt, $($arg)*));
    };
}

fn sessions_file() -> PathBuf {
    let dir = get_data_dir();
    if !dir.exists() {
        let _ = fs::create_dir_all(&dir);
    }
    dir.join("chat_sessions.json")
}

fn read_all() -> Vec<serde_json::Value> {
    let path = sessions_file();
    if !path.exists() {
        return Vec::new();
    }
    match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str::<Vec<serde_json::Value>>(&content).unwrap_or_default(),
        Err(e) => {
            log!("读取会话文件失败: {}", e);
            Vec::new()
        }
    }
}

fn write_all(sessions: &[serde_json::Value]) -> Result<(), String> {
    let path = sessions_file();
    let json =
        serde_json::to_string_pretty(sessions).map_err(|e| format!("序列化会话失败: {}", e))?;
    fs::write(&path, json).map_err(|e| format!("写入会话文件失败: {}", e))?;
    Ok(())
}

fn id_of(v: &serde_json::Value) -> Option<String> {
    v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string())
}

#[tauri::command]
pub fn chat_load_sessions() -> Result<Vec<serde_json::Value>, String> {
    let all = read_all();
    log!("加载 {} 个会话", all.len());
    Ok(all)
}

/// 按 id upsert 单个会话（已存在则覆盖，否则追加）。
#[tauri::command]
pub fn chat_save_session(session: serde_json::Value) -> Result<(), String> {
    let id = id_of(&session).ok_or_else(|| "会话缺少 id".to_string())?;
    let mut all = read_all();
    if let Some(existing) = all
        .iter_mut()
        .find(|s| id_of(s).as_deref() == Some(id.as_str()))
    {
        *existing = session;
    } else {
        all.push(session);
    }
    write_all(&all)
}

#[tauri::command]
pub fn chat_delete_session(id: String) -> Result<(), String> {
    let mut all = read_all();
    let before = all.len();
    all.retain(|s| id_of(s).as_deref() != Some(id.as_str()));
    if all.len() == before {
        return Ok(());
    }
    if all.is_empty() {
        let path = sessions_file();
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        log!("删除最后一个会话，已移除会话文件");
        return Ok(());
    }
    write_all(&all)?;
    log!("已删除会话: {}", id);
    Ok(())
}

#[tauri::command]
pub fn chat_clear_sessions() -> Result<(), String> {
    let path = sessions_file();
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("删除会话文件失败: {}", e))?;
    }
    log!("已清空全部会话");
    Ok(())
}
