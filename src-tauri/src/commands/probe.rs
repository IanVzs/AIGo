/*
 * Copyright (c) 2026 IanVzs. All rights reserved.
 */

use tauri::{AppHandle, Emitter};

use crate::database::{probe::probe_with_recover, ProbeEvent};
use crate::probe_scheduler;

#[tauri::command]
pub fn start_probe_loop(app: AppHandle) -> Result<(), String> {
    probe_scheduler::start(app);
    Ok(())
}

#[tauri::command]
pub fn stop_probe_loop() -> Result<(), String> {
    probe_scheduler::stop();
    Ok(())
}

/// 主动触发一次指定连接的探活；用户在前端点"重试"按钮时调用。
/// 会先把该连接从 dead 集合中移除，下次后台 tick 会再正常探活。
#[tauri::command]
pub async fn probe_connection_now(
    app: AppHandle,
    connection_id: String,
) -> Result<(), String> {
    probe_scheduler::clear_dead_marker(&connection_id);

    let conn_id_for_task = connection_id.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        probe_with_recover(&conn_id_for_task)
    })
    .await
    .map_err(|e| format!("探活任务失败: {}", e))?;

    let event = ProbeEvent::from_outcome(connection_id, outcome);
    app.emit("db-probe-update", &event)
        .map_err(|e| format!("emit db-probe-update 失败: {}", e))?;
    Ok(())
}
