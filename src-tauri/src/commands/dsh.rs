// Copyright (c) 2026 IanVzs. All rights reserved.

//! DeepSeek Harness（dsh web）内嵌支持。
//!
//! dsh web 的鉴权只有一个入口：`dsh web` 启动时打印的
//! `http://127.0.0.1:3080/?token=...`。token 换取 cookie 后，
//! cookie 是 `SameSite=Strict`，因此**不能**用 iframe 嵌入（父页面是
//! `tauri.localhost`，与 `127.0.0.1` 跨站，cookie 不会被发送）。
//!
//! 这里改用 Tauri 子 WebView（顶层浏览上下文）承载 dsh：它不受 SameSite
//! 限制，cookie 由 dsh 自己写入，无需注入。

use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

/// dsh web 默认监听端口。
const DSH_PORT: u16 = 3080;
/// 子 WebView 的 label。
const DSH_WEBVIEW_LABEL: &str = "dsh";
/// 记录「曾经成功登录过」的标记文件，用于重启后自动打开。
const DSH_SESSION_FILE: &str = "dsh_session.json";

/// 跨命令共享的连接状态：已通过 token 校验的启动 URL。
#[derive(Default)]
pub struct DshState {
    url: Mutex<Option<String>>,
    creating: Arc<AtomicBool>,
}

/// 返回给前端的 dsh 状态。
#[derive(Serialize)]
pub struct DshStatus {
    /// 端口是否在监听。
    pub running: bool,
    /// 监听端口。
    pub port: u16,
    /// 本次应用会话内是否已持有校验过的 token。
    pub connected: bool,
    /// 本地是否曾成功登录过（cookie 默认保留 30 天，可直接打开）。
    pub has_session: bool,
}

fn port_open(port: u16) -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(400),
    )
    .is_ok()
}

/// 从用户输入中解析端口和 token。
/// 允许粘贴完整启动 URL，也允许只粘贴 token 本身。
fn parse_input(input: &str) -> Result<(u16, String), String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请粘贴 dsh web 启动时打印的 URL（包含 token）".into());
    }
    if let Ok(url) = tauri::Url::parse(trimmed) {
        if url.scheme() == "http" || url.scheme() == "https" {
            let port = url.port().unwrap_or(DSH_PORT);
            let token = url
                .query_pairs()
                .find(|(k, _)| k.as_ref() == "token")
                .map(|(_, v)| v.to_string())
                .ok_or_else(|| "该 URL 里没有 token，请使用 dsh web 启动时打印的完整 URL".to_string())?;
            if token.is_empty() {
                return Err("URL 里的 token 为空".into());
            }
            return Ok((port, token));
        }
    }
    // 只粘贴了 token
    Ok((DSH_PORT, trimmed.to_string()))
}

/// 用 token 向 dsh 发起一次交换，确认 token 有效（期望 303 + Set-Cookie）。
async fn verify_token(port: u16, token: &str) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{port}/?token={token}");
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("连接 dsh 失败: {e}"))?;
    let status = resp.status().as_u16();
    if status == 303 || status == 302 || status == 301 {
        return Ok(());
    }
    if status == 401 {
        return Err("token 无效或已过期，请重新复制 dsh web 打印的 URL".into());
    }
    Err(format!("dsh 返回了意外状态码 {status}"))
}

fn session_marker() -> std::path::PathBuf {
    crate::commands::config::get_data_dir().join(DSH_SESSION_FILE)
}

fn has_session_marker() -> bool {
    session_marker().exists()
}

fn remember_session() {
    let path = session_marker();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, format!("{{\"port\":{DSH_PORT}}}"));
}

fn status_of(app: &AppHandle) -> DshStatus {
    let in_memory = app
        .try_state::<DshState>()
        .and_then(|s| s.url.lock().ok().map(|g| g.is_some()))
        .unwrap_or(false);
    DshStatus {
        running: port_open(DSH_PORT),
        port: DSH_PORT,
        connected: in_memory,
        has_session: has_session_marker(),
    }
}

/// 查询 dsh 运行与连接状态。
#[tauri::command]
pub async fn dsh_status(app: AppHandle) -> DshStatus {
    status_of(&app)
}

/// 校验用户粘贴的 token / 启动 URL，并记录待加载地址。
#[tauri::command]
pub async fn dsh_connect(app: AppHandle, input: String) -> Result<DshStatus, String> {
    let (port, token) = parse_input(&input)?;
    if !port_open(port) {
        return Err(format!(
            "127.0.0.1:{port} 没有服务在监听，请先在终端运行 dsh web"
        ));
    }
    verify_token(port, &token).await?;
    let url = format!("http://127.0.0.1:{port}/?token={token}");
    if let Some(state) = app.try_state::<DshState>() {
        if let Ok(mut guard) = state.url.lock() {
            *guard = Some(url);
        }
    }
    remember_session();
    Ok(status_of(&app))
}

/// 在 Chat 页指定区域创建 / 显示 dsh 子 WebView。
/// 坐标与尺寸为逻辑像素，相对主窗口客户区。
#[tauri::command]
pub async fn dsh_show(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if width < 1.0 || height < 1.0 {
        return Ok(());
    }

    // 优先用已校验的 URL；否则若本地曾成功登录过，直接以无 token 的干净地址
    // 打开（cookie 30 天有效），避免用户每次都要重新粘贴 URL。
    let url = app
        .try_state::<DshState>()
        .and_then(|s| s.url.lock().ok().and_then(|g| g.clone()))
        .or_else(|| {
            if has_session_marker() {
                Some(format!("http://127.0.0.1:{DSH_PORT}/"))
            } else {
                None
            }
        })
        .unwrap_or_else(|| format!("http://127.0.0.1:{DSH_PORT}/"));

    if let Some(webview) = app.get_webview(DSH_WEBVIEW_LABEL) {
        let _ = webview.set_position(LogicalPosition::new(x, y));
        let _ = webview.set_size(LogicalSize::new(width, height));
        let _ = webview.show();
        return Ok(());
    }

    let Some(state) = app.try_state::<DshState>() else {
        return Err("dsh 状态未初始化".into());
    };
    let creating = state.creating.clone();
    if creating.swap(true, Ordering::SeqCst) {
        return Ok(()); // 已有创建在进行中
    }

    // Windows 上在命令线程里创建子 WebView 会死锁（add_child 需要主线程），
    // Tauri 文档要求放到独立线程。
    let handle = app.clone();
    std::thread::spawn(move || {
        spawn_dsh_webview(&handle, url, x, y, width, height);
        creating.store(false, Ordering::SeqCst);
    });
    Ok(())
}

fn spawn_dsh_webview(
    handle: &AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) {
    let Ok(parsed) = url.parse::<tauri::Url>() else {
        eprintln!("[dsh] 无效地址: {url}");
        return;
    };
    let Some(window) = handle.get_window("main") else {
        return;
    };
    let builder = WebviewBuilder::new(DSH_WEBVIEW_LABEL, WebviewUrl::External(parsed));
    if let Err(e) = window.add_child(
        builder,
        LogicalPosition::new(x, y),
        LogicalSize::new(width, height),
    ) {
        eprintln!("[dsh] 创建子 WebView 失败: {e}");
    }
}

/// 关闭并销毁 dsh 子 WebView（重新连接时使用）。同时清掉内存中的旧 token URL。
#[tauri::command]
pub async fn dsh_close(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(DSH_WEBVIEW_LABEL) {
        let _ = webview.close();
    }
    if let Some(state) = app.try_state::<DshState>() {
        if let Ok(mut guard) = state.url.lock() {
            *guard = None;
        }
    }
    Ok(())
}

/// 隐藏 dsh 子 WebView（切到其他页面时调用）。
#[tauri::command]
pub async fn dsh_hide(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(DSH_WEBVIEW_LABEL) {
        let _ = webview.hide();
    }
    Ok(())
}

/// 启动 `dsh web`，从 stdout 抓取带 token 的启动 URL 并自动连接。
#[tauri::command]
pub async fn dsh_launch(app: AppHandle) -> Result<DshStatus, String> {
    if port_open(DSH_PORT) {
        return Err("dsh 已在运行，请把终端里 dsh web 打印的 URL 粘贴进来连接".into());
    }
    let url = tauri::async_runtime::spawn_blocking(launch_and_capture)
        .await
        .map_err(|e| e.to_string())??;
    dsh_connect(app, url).await
}

fn launch_and_capture() -> Result<String, String> {
    let command_line = format!("dsh web --no-open --port {DSH_PORT}");
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", command_line.as_str()])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 dsh 失败（请确认已安装并加入 PATH）: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 dsh 输出".to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim().to_string();
            if let Some(rest) = line.strip_prefix("dsh web: ") {
                if rest.starts_with("http") {
                    let _ = tx.send(rest.to_string());
                    break;
                }
            }
        }
    });
    // 进程句柄交给系统管理，避免 drop 时被回收逻辑影响。
    std::mem::forget(child);
    rx.recv_timeout(Duration::from_secs(45))
        .map_err(|_| "等待 dsh 启动超时（45s），请手动在终端运行 dsh web 后粘贴 URL".to_string())
}

/// 在系统默认浏览器中打开 dsh。
#[tauri::command]
pub async fn dsh_open_browser(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(format!("http://127.0.0.1:{DSH_PORT}/"), None::<&str>)
        .map_err(|e| format!("打开浏览器失败: {e}"))
}
