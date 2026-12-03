#[tauri::command]
pub fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
pub fn log_frontend_message(message: String) {
    println!("[前端日志] {}", message);
}

/// 标题栏右键打开「窗口操作菜单」（最小化/最大化/移动/关闭…）。
///
/// - Linux：通过 KDE 的 kglobalaccel D-Bus 接口触发 KWin 菜单（先 busctl，
///   不可用再退回 gdbus）。
/// - Windows：发送 `WM_SYSCOMMAND + SC_KEYMENU`（等价 Alt+Space），由系统
///   在标题栏位置弹出原生系统菜单。
/// - 其他平台（macOS 标题栏右键由系统自带行为处理）：暂不支持。
#[tauri::command]
pub fn open_window_operations_menu(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let _ = &app; // Linux 路径不需要 AppHandle，避免未使用告警
        let busctl = std::process::Command::new("busctl")
            .args([
                "--user",
                "call",
                "org.kde.kglobalaccel",
                "/component/kwin",
                "org.kde.kglobalaccel.Component",
                "invokeShortcut",
                "s",
                "Window Operations Menu",
            ])
            .output();

        if let Ok(output) = busctl {
            if output.status.success() {
                return Ok(());
            }
        }

        let gdbus = std::process::Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.kde.kglobalaccel",
                "--object-path",
                "/component/kwin",
                "--method",
                "org.kde.kglobalaccel.Component.invokeShortcut",
                "Window Operations Menu",
            ])
            .output()
            .map_err(|e| format!("触发窗口操作菜单失败: {}", e))?;

        if gdbus.status.success() {
            Ok(())
        } else {
            Err("当前桌面环境不支持通过 KWin 打开窗口操作菜单".to_string())
        }
    }

    #[cfg(windows)]
    {
        use tauri::Manager;
        let Some(window) = app.get_webview_window("main") else {
            return Err("主窗口不可用".to_string());
        };
        let hwnd = window.hwnd().map_err(|e| format!("获取窗口句柄失败: {e}"))?;

        const WM_SYSCOMMAND: u32 = 0x0112;
        const SC_KEYMENU: usize = 0xF100;
        const VK_SPACE: isize = 0x20; // Alt+Space 组合，弹出系统菜单
        #[link(name = "user32")]
        extern "system" {
            fn SendMessageW(
                hwnd: *mut core::ffi::c_void,
                msg: u32,
                wparam: usize,
                lparam: isize,
            ) -> isize;
        }
        unsafe {
            SendMessageW(hwnd.0, WM_SYSCOMMAND, SC_KEYMENU, VK_SPACE);
        }
        Ok(())
    }

    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = &app;
        Err("当前平台暂不支持标题栏右键打开窗口操作菜单".to_string())
    }
}
