#[tauri::command]
pub fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
pub fn log_frontend_message(message: String) {
    println!("[前端日志] {}", message);
}

#[tauri::command]
pub fn open_window_operations_menu() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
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

    #[cfg(not(target_os = "linux"))]
    {
        Err("当前平台暂不支持标题栏右键打开窗口操作菜单".to_string())
    }
}
