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
use tauri::{AppHandle, Manager};
#[cfg(not(target_os = "linux"))]
use tauri::{LogicalPosition, LogicalSize, WebviewBuilder, WebviewUrl};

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

    // Linux（GTK）：Tauri 的子 WebView 会被塞进主窗口默认的 GtkBox(vbox)。
    // 两个 webview 都 expand，于是各占窗口一半高度——这正是「dsh 只显示在
    // 窗口下半部分、且盖住整个下半部分」的原因；Tauri 的 set_position 在 GTK
    // 后端也不生效。这里把 dsh 的 GTK widget 从 vbox 摘出来，重新挂到覆盖整窗
    // 的 GtkOverlay 里的 GtkFixed（绝对定位），按 stage 矩形摆放。整个过程都在
    // GTK 客户端内完成，不依赖合成器窗口定位，因此 Wayland / X11 都成立。
    #[cfg(target_os = "linux")]
    {
        if app.get_webview(DSH_WEBVIEW_LABEL).is_some() {
            linux_embed::apply(&app, x, y, width, height);
            return Ok(());
        }

        let Some(state) = app.try_state::<DshState>() else {
            return Err("dsh 状态未初始化".into());
        };
        let creating = state.creating.clone();
        if creating.swap(true, Ordering::SeqCst) {
            return Ok(()); // 已有创建在进行中
        }
        let handle = app.clone();
        std::thread::spawn(move || {
            linux_embed::create(&handle, &url, x, y, width, height);
            creating.store(false, Ordering::SeqCst);
        });
        Ok(())
    }

    // Windows/macOS：子 WebView（顶层浏览上下文），坐标即主窗口客户区内偏移。
    #[cfg(not(target_os = "linux"))]
    {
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
}

/// Windows/macOS：创建 dsh 子 WebView（顶层浏览上下文）。
/// 必须在非主线程调用：`add_child` 内部需要回到主线程完成创建，
/// 在主线程调用会死锁。
#[cfg(not(target_os = "linux"))]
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
        eprintln!("[dsh] 主窗口不可用");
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

/// Linux/GTK 内嵌：把 dsh 子 WebView 的 GTK widget 从主窗口默认 vbox 里
/// 摘出来，放进覆盖整窗的 GtkOverlay 中的 GtkFixed 绝对定位容器。
///
/// Tauri 在 Linux 上把子 WebView 直接 pack 进窗口默认 vbox（两者都 expand，
/// 于是各占半窗）；其 set_position/set_size 在 GTK 后端也不生效。重挂到
/// GtkFixed 后位置、尺寸完全由我们按前端传来的 stage 矩形控制，且纯客户端
/// 布局，Wayland / X11 行为一致。
#[cfg(target_os = "linux")]
mod linux_embed {
    use gtk::prelude::*;
    use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

    use super::DSH_WEBVIEW_LABEL;

    /// 创建 dsh 子 WebView 并立即内嵌到 stage 矩形。
    /// 必须从非主线程调用：`add_child` 内部靠 channel 等待主线程完成创建，
    /// 在主线程调用会死锁。
    pub fn create(app: &AppHandle, url: &str, x: f64, y: f64, width: f64, height: f64) {
        let Ok(parsed) = url.parse::<tauri::Url>() else {
            eprintln!("[dsh] 无效地址: {url}");
            return;
        };
        let Some(main) = app.get_window("main") else {
            eprintln!("[dsh] 主窗口不可用");
            return;
        };
        let builder =
            WebviewBuilder::new(DSH_WEBVIEW_LABEL, WebviewUrl::External(parsed)).focused(false);
        match main.add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        ) {
            Ok(_) => apply(app, x, y, width, height),
            Err(e) => eprintln!("[dsh] 创建子 WebView 失败: {e}"),
        }
    }

    /// 把 dsh WebView 贴合到主窗口客户区内 (x, y, width, height) 的逻辑像素矩形。
    /// 可在任意线程调用，GTK 操作会被派发到主线程执行。
    pub fn apply(app: &AppHandle, x: f64, y: f64, width: f64, height: f64) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = place(&handle, x, y, width, height) {
                eprintln!("[dsh] 内嵌定位失败: {e}");
            }
        });
    }

    /// 隐藏 dsh 覆盖层，避免它继续遮挡主页面。可在任意线程调用。
    pub fn hide(app: &AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(fixed) = find_fixed(&handle) {
                fixed.hide();
            }
        });
    }

    /// 必须在 GTK 主线程调用。
    fn place(app: &AppHandle, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
        let main = app
            .get_window("main")
            .ok_or_else(|| "主窗口不可用".to_string())?;
        let window = main.gtk_window().map_err(|e| e.to_string())?;
        let vbox = main.default_vbox().map_err(|e| e.to_string())?;
        let overlay = ensure_overlay(&window, &vbox);
        let fixed = ensure_fixed(&overlay);

        let x = x.max(0.0).round() as i32;
        let y = y.max(0.0).round() as i32;
        let width = width.max(1.0).round() as i32;
        let height = height.max(1.0).round() as i32;

        let widget = dsh_widget(&vbox, &fixed)?;
        // GtkOverlay 会给 overlay 子控件单独建一个 GdkWindow，窗口几何 =
        // 「主区域 + halign/valign + 四边 margin」。必须让这个窗口只覆盖 stage
        // 矩形：否则铺满整窗的窗口会吞掉侧边栏/标题栏的点击。
        // 做法：Fill + 四边 margin，把窗口收缩到矩形；fixed 内部坐标从 0,0 起。
        let win_alloc = window.allocation();
        let (win_w, win_h) = (win_alloc.width(), win_alloc.height());
        let margin_end = (win_w - x - width).max(0);
        let margin_bottom = (win_h - y - height).max(0);
        fixed.set_halign(gtk::Align::Fill);
        fixed.set_valign(gtk::Align::Fill);
        fixed.set_margin_start(x);
        fixed.set_margin_top(y);
        fixed.set_margin_end(margin_end);
        fixed.set_margin_bottom(margin_bottom);
        fixed.move_(&widget, 0, 0);
        widget.set_size_request(width, height);
        fixed.show_all();
        widget.show_all();

        Ok(())
    }

    /// 找到 dsh 的 GTK widget：优先用已在内嵌容器里的；否则把 vbox 最后一个
    /// 子 widget（新建的 dsh webview 被 pack 在 main webview 之后）摘出来。
    fn dsh_widget(vbox: &gtk::Box, fixed: &gtk::Fixed) -> Result<gtk::Widget, String> {
        if let Some(widget) = fixed.children().into_iter().next() {
            return Ok(widget);
        }
        let children = vbox.children();
        if children.len() < 2 {
            return Err("dsh WebView 尚未挂到窗口".into());
        }
        let widget = children.into_iter().last().unwrap();
        if let Some(parent) = widget.parent() {
            if let Some(container) = parent.downcast_ref::<gtk::Container>() {
                container.remove(&widget);
            }
        }
        fixed.add(&widget);
        Ok(widget)
    }

    /// 保证主窗口默认 vbox 被一层 GtkOverlay 包住（只做一次）。
    fn ensure_overlay(window: &gtk::ApplicationWindow, vbox: &gtk::Box) -> gtk::Overlay {
        if let Some(parent) = vbox.parent() {
            if let Ok(overlay) = parent.downcast::<gtk::Overlay>() {
                return overlay;
            }
        }
        let overlay = gtk::Overlay::new();
        window.remove(vbox);
        overlay.add(vbox);
        window.add(&overlay);
        overlay.show_all();
        overlay
    }

    /// 取覆盖层里的绝对定位容器（没有就建一个）。
    fn ensure_fixed(overlay: &gtk::Overlay) -> gtk::Fixed {
        if let Some(fixed) = fixed_of(overlay) {
            return fixed;
        }
        let fixed = gtk::Fixed::new();
        fixed.set_halign(gtk::Align::Start);
        fixed.set_valign(gtk::Align::Start);
        overlay.add_overlay(&fixed);
        fixed.show();
        fixed
    }

    fn fixed_of(overlay: &gtk::Overlay) -> Option<gtk::Fixed> {
        overlay
            .children()
            .into_iter()
            .find_map(|child| child.downcast::<gtk::Fixed>().ok())
    }

    fn find_fixed(app: &AppHandle) -> Option<gtk::Fixed> {
        let main = app.get_window("main")?;
        let vbox = main.default_vbox().ok()?;
        let overlay = vbox.parent()?.downcast::<gtk::Overlay>().ok()?;
        fixed_of(&overlay)
    }
}

/// 关闭并销毁 dsh 视图（重新连接时使用）。同时清掉内存中的旧 token URL。
#[tauri::command]
pub async fn dsh_close(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        if let Some(webview) = app.get_webview(DSH_WEBVIEW_LABEL) {
            let _ = webview.close();
        }
        linux_embed::hide(&app);
    }
    #[cfg(not(target_os = "linux"))]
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

/// 隐藏 dsh 视图（切到其他页面时调用）。
#[tauri::command]
pub async fn dsh_hide(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        if let Some(webview) = app.get_webview(DSH_WEBVIEW_LABEL) {
            let _ = webview.hide();
        }
        linux_embed::hide(&app);
    }
    #[cfg(not(target_os = "linux"))]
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

/// 构造执行 `dsh web` 的命令行解释器。
///
/// - Windows：`cmd /C`。
/// - Unix：交互式 bash，使 `~/.bashrc` 里的 PATH（pnpm、node 等）生效。
///   从桌面图标启动的 App 继承的是桌面会话环境，通常不含用户自定义目录，
///   直接 spawn `dsh` 会报 ENOENT。
fn build_launch_command(command_line: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", command_line]);
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        cmd
    }
    #[cfg(not(windows))]
    {
        // `exec` 让 shell 被 dsh 自身替换，不留多余常驻进程。
        let script = format!("exec {command_line}");
        let cmd = if std::path::Path::new("/bin/bash").exists() {
            let mut c = Command::new("/bin/bash");
            c.args(["-i", "-c", script.as_str()]);
            c
        } else {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", script.as_str()]);
            c
        };
        cmd
    }
}

fn launch_and_capture() -> Result<String, String> {
    let command_line = format!("dsh web --no-open --port {DSH_PORT}");
    let mut cmd = build_launch_command(&command_line);
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 dsh 失败（无法执行命令解释器）: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 dsh 输出".to_string())?;

    // 持续抽干 stderr：既避免子进程写满管道阻塞，也保留失败原因给用户看。
    let stderr_tail = Arc::new(Mutex::new(Vec::<String>::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = stderr_tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                let line = line.trim().to_string();
                if line.is_empty() {
                    continue;
                }
                if let Ok(mut guard) = tail.lock() {
                    guard.push(line);
                    if guard.len() > 20 {
                        guard.remove(0);
                    }
                }
            }
        });
    }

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

    match rx.recv_timeout(Duration::from_secs(45)) {
        Ok(url) => Ok(url),
        Err(_) => {
            let tail = stderr_tail
                .lock()
                .map(|g| g.join("\n"))
                .unwrap_or_default();
            if tail.is_empty() {
                Err("等待 dsh 启动超时（45s），请手动在终端运行 dsh web 后粘贴 URL".to_string())
            } else {
                Err(format!(
                    "等待 dsh 启动超时（45s），dsh 输出：\n{tail}"
                ))
            }
        }
    }
}

/// 在系统默认浏览器中打开 dsh。
#[tauri::command]
pub async fn dsh_open_browser(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(format!("http://127.0.0.1:{DSH_PORT}/"), None::<&str>)
        .map_err(|e| format!("打开浏览器失败: {e}"))
}
