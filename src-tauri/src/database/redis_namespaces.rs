/*
 * Copyright (c) 2026 IanVzs. All rights reserved.
 */

//! 用户主动声明的 Redis 虚拟 db 命名空间持久化。
//!
//! 背景：本项目 Redis 树用 `dbN:` 前缀作为虚拟 db 边界——这是一种约定，
//! Redis 自身只认识 0~15 号物理库。
//!
//! 痛点：枚举只能发现"已有 key"的前缀，所以"新建空库"会立刻被刷掉。
//! 用户的工作流被卡住：建库 → 还没写数据 → 刷新 → 库消失 → 没法写。
//!
//! 解决：把用户「新建」的虚拟 db 名持久化到这里。`get_databases` 把扫描
//! 结果与本表合并，让"空库"也保留在树里直到用户显式移除。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use crate::commands::config::get_data_dir;

static STATE: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();

fn file_path() -> PathBuf {
    get_data_dir().join("redis_virtual_dbs.json")
}

fn load_from_disk() -> HashMap<String, Vec<String>> {
    fs::read_to_string(file_path())
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, Vec<String>>>(&s).ok())
        .unwrap_or_default()
}

fn state() -> &'static Mutex<HashMap<String, Vec<String>>> {
    STATE.get_or_init(|| Mutex::new(load_from_disk()))
}

fn lock_state() -> std::sync::MutexGuard<'static, HashMap<String, Vec<String>>> {
    state().lock().unwrap_or_else(|p| p.into_inner())
}

fn save_locked(map: &HashMap<String, Vec<String>>) -> Result<(), String> {
    let path = file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let json = serde_json::to_string_pretty(map)
        .map_err(|e| format!("序列化失败: {}", e))?;
    fs::write(&path, json).map_err(|e| format!("写入失败: {}", e))?;
    Ok(())
}

/// 返回某连接下用户已声明的虚拟 db 名（按名字升序）。
pub fn declared_for(connection_id: &str) -> Vec<String> {
    let mut list = lock_state().get(connection_id).cloned().unwrap_or_default();
    list.sort();
    list
}

/// 声明一个新的虚拟 db（去重；空名字拒绝；持久化）。
pub fn declare(connection_id: &str, name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("数据库名称不能为空".to_string());
    }
    let mut guard = lock_state();
    let list = guard.entry(connection_id.to_string()).or_default();
    if !list.iter().any(|x| x == trimmed) {
        list.push(trimmed.to_string());
    }
    save_locked(&guard)
}

/// 移除一个用户声明的虚拟 db（不影响 Redis 实际数据）。
pub fn undeclare(connection_id: &str, name: &str) -> Result<(), String> {
    let mut guard = lock_state();
    if let Some(list) = guard.get_mut(connection_id) {
        list.retain(|x| x != name);
        if list.is_empty() {
            guard.remove(connection_id);
        }
    }
    save_locked(&guard)
}

/// 连接被删除时清掉它名下所有声明。
pub fn clear_connection(connection_id: &str) {
    let mut guard = lock_state();
    if guard.remove(connection_id).is_some() {
        let _ = save_locked(&guard);
    }
}
