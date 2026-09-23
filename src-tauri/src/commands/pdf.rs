// Copyright (c) 2026 IanVzs. All rights reserved.

//! PDF 工具的落盘：把前端合并好的 PDF 字节写到用户选定位置。
//! PDF 属于用户主动导出，路径完全由用户在保存对话框里决定，不经过数据目录。

use base64::{engine::general_purpose, Engine as _};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// 弹保存对话框，把 base64 编码的 PDF 字节写入用户选定路径。
/// 返回最终写入的路径；用户取消时返回 Err("用户取消保存")。
#[tauri::command]
pub async fn pdf_save(
    app: AppHandle,
    filename: String,
    bytes: String,
) -> Result<String, String> {
    // 用 oneshot 把回调式 save_file 转成 await，避免 blocking_save_file 在主线程死锁
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&filename)
        .add_filter("PDF", &["pdf"])
        .save_file(move |path| {
            let _ = tx.send(path);
        });

    let picked = rx.await.map_err(|e| format!("保存对话框异常: {}", e))?;
    let path = match picked {
        Some(p) => p.into_path().map_err(|e| format!("路径解析失败: {}", e))?,
        None => return Err("用户取消保存".into()),
    };

        let data = general_purpose::STANDARD
        .decode(&bytes)
        .map_err(|e| format!("base64 解码失败: {}", e))?;

    let byte_len = data.len();
    std::fs::write(&path, data).map_err(|e| format!("写入 PDF 失败: {}", e))?;

    println!("[PDF] 已保存 {} ({} bytes)", path.display(), byte_len);
    Ok(path.to_string_lossy().to_string())
}