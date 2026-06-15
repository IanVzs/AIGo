/*
 * Copyright (c) 2026 IanVzs. All rights reserved.
 */

//! 数据库连接的后台轮询调度器。
//!
//! 策略：
//! - 由前端在打开 DB 视图时通过 [`start`] 启动，关闭视图时 [`stop`] 停止
//! - 每 [`PROBE_INTERVAL`] 一次 tick，遍历所有保存的连接、并行探活
//! - 某条连接被判 dead 后加入 dead 集合，**下一轮 tick 跳过该连接**，
//!   直到用户主动触发（通过 [`clear_dead_marker`]）或重新启动调度器
//! - 每条连接的探活结果通过 tauri `db-probe-update` 事件 emit 给前端

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::database::{
    probe::{probe_with_recover, ProbeEvent, ProbeOutcome},
    ConnectionManager,
};

const PROBE_INTERVAL: Duration = Duration::from_secs(180);
const PROBE_EVENT: &str = "db-probe-update";

struct SchedulerState {
    handle: Option<tauri::async_runtime::JoinHandle<()>>,
    dead_connections: HashSet<String>,
}

fn state() -> &'static Mutex<SchedulerState> {
    static SCHEDULER: OnceLock<Mutex<SchedulerState>> = OnceLock::new();
    SCHEDULER.get_or_init(|| {
        Mutex::new(SchedulerState {
            handle: None,
            dead_connections: HashSet::new(),
        })
    })
}

/// 启动后台轮询；已在跑时为 no-op（幂等）。
pub fn start(app: AppHandle) {
    let mut guard = state().lock().unwrap();
    if guard.handle.is_some() {
        return;
    }
    guard.dead_connections.clear();
    drop(guard);

    let handle = tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(PROBE_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            // tokio interval 的第一次 tick 是立即返回，所以本循环开头会先跑一次探活，
            // 然后每 PROBE_INTERVAL 一次。
            ticker.tick().await;
            tick_once(&app).await;
        }
    });

    let mut guard = state().lock().unwrap();
    guard.handle = Some(handle);
}

/// 停止后台轮询；未启动时为 no-op。
pub fn stop() {
    let mut guard = state().lock().unwrap();
    if let Some(h) = guard.handle.take() {
        h.abort();
    }
    guard.dead_connections.clear();
}

/// 用户主动触发的重连 / 重新探活时调用，把该连接从 dead 集合移除，
/// 下次 tick 会再次探活它。返回值表示该连接此前是否被标记为 dead。
pub fn clear_dead_marker(connection_id: &str) -> bool {
    let mut guard = state().lock().unwrap();
    guard.dead_connections.remove(connection_id)
}

async fn tick_once(app: &AppHandle) {
    let connections = ConnectionManager::get_all_connections();
    let dead_snapshot = {
        let guard = state().lock().unwrap();
        guard.dead_connections.clone()
    };

    let mut tasks = Vec::new();
    for conn in connections {
        if dead_snapshot.contains(&conn.id) {
            continue;
        }
        let connection_id = conn.id.clone();
        let task = tauri::async_runtime::spawn_blocking(move || {
            let outcome = probe_with_recover(&connection_id);
            (connection_id, outcome)
        });
        tasks.push(task);
    }

    for task in tasks {
        let (connection_id, outcome) = match task.await {
            Ok(v) => v,
            Err(err) => {
                eprintln!("[probe] 任务 join 失败: {}", err);
                continue;
            }
        };

        if matches!(outcome, ProbeOutcome::Dead { .. }) {
            let mut guard = state().lock().unwrap();
            guard.dead_connections.insert(connection_id.clone());
        }

        let event = ProbeEvent::from_outcome(connection_id, outcome);
        if let Err(err) = app.emit(PROBE_EVENT, &event) {
            eprintln!("[probe] emit {} 失败: {}", PROBE_EVENT, err);
        }
    }
}
