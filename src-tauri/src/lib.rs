pub mod ai;
pub mod ai_metrics;
pub mod commands;
pub mod database;
pub mod probe_scheduler;
pub mod utils;

use commands::init_config;
use tauri::Manager;

/// Removes the appmenu GTK module from GTK_MODULES before GTK initializes.
///
/// Many Linux desktop sessions (Ubuntu/Unity heritage) inject
/// `appmenu-gtk-module` into GTK_MODULES for a global app menu, but distros
/// like Fedora don't ship it, so GTK logs a noisy
/// `Failed to load module "appmenu-gtk-module"` warning at startup. The module
/// never loads anyway, so stripping it only removes the warning, not behavior.
#[cfg(target_os = "linux")]
fn strip_appmenu_gtk_module() {
    let Ok(modules) = std::env::var("GTK_MODULES") else { return };
    if !modules.contains("appmenu-gtk-module") {
        return;
    }
    let filtered: Vec<&str> = modules
        .split(':')
        .filter(|m| !m.is_empty() && !m.contains("appmenu-gtk-module"))
        .collect();
    if filtered.is_empty() {
        std::env::remove_var("GTK_MODULES");
    } else {
        std::env::set_var("GTK_MODULES", filtered.join(":"));
    }
}

/// Avoid GTK hard-aborting on native file/folder dialogs when the active icon
/// theme is incomplete (missing `image-missing.svg`).
///
/// Broken themes like a partial "Infinity" install cause
/// `gtkiconhelper.c: ensure_surface_for_gicon` assertion failures — often when
/// the user cancels a dialog with Esc — which kills the whole process.
/// Process-local fallback to Adwaita keeps dialogs usable without changing the
/// desktop-wide theme.
#[cfg(target_os = "linux")]
fn ensure_safe_gtk_icon_theme() {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    fn theme_has_image_missing(theme: &str) -> bool {
        if theme.is_empty() || theme == "Adwaita" || theme == "hicolor" {
            return true;
        }
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Some(home) = dirs::home_dir() {
            roots.push(home.join(".local/share/icons"));
            roots.push(home.join(".icons"));
        }
        roots.push(PathBuf::from("/usr/share/icons"));
        roots.push(PathBuf::from("/usr/local/share/icons"));

        let relative = Path::new(theme)
            .join("scalable")
            .join("status")
            .join("image-missing.svg");
        let mut saw_theme_dir = false;
        for root in roots {
            let theme_dir = root.join(theme);
            if theme_dir.is_dir() {
                saw_theme_dir = true;
                if theme_dir.join("scalable/status/image-missing.svg").is_file()
                    || root.join(&relative).is_file()
                {
                    return true;
                }
            }
        }
        // Unknown / not installed theme: leave alone. Only override when the
        // theme exists but is clearly broken.
        !saw_theme_dir
    }

    fn current_icon_theme() -> Option<String> {
        if let Ok(theme) = std::env::var("GTK_ICON_THEME_NAME") {
            let theme = theme.trim().trim_matches('"').trim_matches('\'').to_string();
            if !theme.is_empty() {
                return Some(theme);
            }
        }
        let output = Command::new("gsettings")
            .args(["get", "org.gnome.desktop.interface", "icon-theme"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let raw = String::from_utf8_lossy(&output.stdout);
        let theme = raw
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_string();
        if theme.is_empty() {
            None
        } else {
            Some(theme)
        }
    }

    let adwaita_ok =
        Path::new("/usr/share/icons/Adwaita/scalable/status/image-missing.svg").is_file();
    if !adwaita_ok {
        return;
    }
    let Some(theme) = current_icon_theme() else {
        return;
    };
    if theme_has_image_missing(&theme) {
        return;
    }
    // Best-effort repair for the user's theme so other GTK apps benefit too.
    if let Some(home) = dirs::home_dir() {
        let theme_root = home.join(".local/share/icons").join(&theme);
        if theme_root.is_dir() {
            let dest_dir = theme_root.join("scalable/status");
            let dest = dest_dir.join("image-missing.svg");
            if !dest.exists() {
                let src = Path::new("/usr/share/icons/Adwaita/scalable/status/image-missing.svg");
                let _ = std::fs::create_dir_all(&dest_dir);
                let _ = std::fs::copy(src, &dest);
                if dest.is_file() {
                    return;
                }
            }
        }
    }
    std::env::set_var("GTK_ICON_THEME_NAME", "Adwaita");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Must run before Tauri/GTK initializes the event loop (see fn docs).
    #[cfg(target_os = "linux")]
    {
        strip_appmenu_gtk_module();
        ensure_safe_gtk_icon_theme();
    }

    init_config();
    crate::ai::init_ai();

    tauri::Builder::default()
        .setup(|app| {
            // 允许 Webview 通过 asset:// 读取本地产物（结果区视频/图片/音频预览）
            // 只在启动时授权一次；数据目录可能在配置中自定义，故动态加入实际路径。
            let scope = app.asset_protocol_scope();
            let roots = [
                commands::config::get_data_dir(),
                commands::llm_test::artifact_root(),
            ];
            for root in roots.iter() {
                if let Err(e) = scope.allow_directory(root, true) {
                    eprintln!("[asset-protocol] 授权目录失败 {}: {}", root.display(), e);
                }
            }
            Ok(())
        })
        .manage(commands::DshState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            // 工具命令
            utils::greet,
            utils::log_frontend_message,
            utils::open_window_operations_menu,
            // 连接管理命令
            commands::save_connection,
            commands::get_connections,
            commands::delete_connection,
            commands::reconnect_connection,
            // 数据库操作命令
            commands::get_databases,
            commands::get_table_structure,
            commands::get_table_data,
            commands::execute_sql_query,
            commands::add_redis_database,
            commands::remove_redis_database,
            commands::get_pg_tables,
            commands::execute_sql_paged,
            commands::count_sql_rows,
            commands::generate_sql_from_nl,
            // 历史记录命令
            commands::save_pinned_history,
            commands::load_pinned_history,
            commands::delete_pinned_history,
            // 字段配置命令
            commands::save_fields_config,
            commands::load_fields_config,
            // 配置目录命令
            commands::get_data_directory,
            commands::set_data_directory,
            commands::migrate_data_directory,
            commands::get_data_files_info,
            commands::check_data_dir_safety,
            commands::preview_data_migration,
            // 接口测试数据命令
            commands::save_api_test_data,
            commands::load_api_test_data,
            commands::delete_api_test_data,
            // 数据库连接配置命令
            commands::save_db_connection_config,
            commands::load_db_connection_configs,
            commands::delete_db_connection_config,
            // 小工具页面pdf功能
            commands::pdf_save,
            // HTTP请求命令（定义在 commands::http_send，供 generate_handler 生成桥接）
            commands::http_send::send_http_request,
            // AI / 模型管理命令
            commands::ai::get_llm_profiles,
            commands::ai::add_llm_profile,
            commands::ai::update_llm_profile,
            commands::ai::remove_llm_profile,
            commands::ai::set_llm_primary,
            commands::ai::set_llm_backups,
            commands::ai::reload_llm_config,
            commands::ai::test_llm_profile,
            commands::ai::get_llm_metrics,
            commands::ai::get_llm_recent_records,
            commands::ai::reset_llm_metrics,
            commands::ai::ai_chat,
            commands::ai::ai_chat_messages,
            // 大模型测试台
            commands::llm_test::llm_test_get_config,
            commands::llm_test::llm_test_set_artifact_dir,
            commands::llm_test::llm_test_list_providers,
            commands::llm_test::llm_test_add_provider,
            commands::llm_test::llm_test_update_provider,
            commands::llm_test::llm_test_remove_provider,
            commands::llm_test::llm_test_list_protocols,
            commands::llm_test::llm_test_save_protocol,
            commands::llm_test::llm_test_remove_protocol,
            commands::llm_test::llm_test_save_models,
            commands::llm_test::llm_test_fetch_models,
            commands::llm_test::llm_test_preview_parse,
            commands::llm_test::llm_test_run,
            commands::llm_test::llm_test_preview_request,
            commands::llm_test::llm_test_stream_text,
            commands::llm_test::llm_test_video_submit,
            commands::llm_test::llm_test_video_poll,
            commands::llm_test::llm_test_video_cancel,
            commands::llm_test::llm_test_open_artifact_dir,
            commands::llm_test::llm_test_read_log,
            commands::llm_test::llm_test_log_frontend,
            commands::llm_test::llm_test_video_check,
            commands::llm_test::llm_test_open_log_dir,
            // Chat 本地智能体工具
            commands::agent::agent_get_settings,
            commands::agent::agent_save_settings,
            commands::agent::agent_forget_trust,
            commands::agent::agent_scan_skills,
            commands::agent::agent_mcp_list_tools,
            commands::agent::agent_assess_tool_request,
            commands::agent::agent_execute_tool,
            commands::agent::agent_run_turn,
            commands::agent::agent_stop_stream,
            // 聊天会话持久化（多轮对话 / 历史归档）
            commands::chat_store::chat_load_sessions,
            commands::chat_store::chat_save_session,
            commands::chat_store::chat_delete_session,
            commands::chat_store::chat_clear_sessions,
            // 常用 SQL / Redis 片段的分类管理
            commands::sql_store::sql_snippets_load,
            commands::sql_store::sql_snippets_save,
            // 数据库连接探活与轮询
            commands::probe::start_probe_loop,
            commands::probe::stop_probe_loop,
            commands::probe::probe_connection_now,
            // 本地搜索（文件名 + 文本正文）
            commands::local_search::local_search_get_config,
            commands::local_search::local_search_set_index_dir,
            commands::local_search::local_search_state,
            commands::local_search::local_search_add_root,
            commands::local_search::local_search_remove_root,
            commands::local_search::local_search_pick_root,
            commands::local_search::local_search_scan,
            commands::local_search::local_search_cancel_scan,
            commands::local_search::local_search_query,
            commands::local_search::local_search_open,
            commands::local_search::local_search_reveal,
            // DeepSeek Harness（dsh web）内嵌
            commands::dsh::dsh_status,
            commands::dsh::dsh_connect,
            commands::dsh::dsh_show,
            commands::dsh::dsh_hide,
            commands::dsh::dsh_close,
            commands::dsh::dsh_launch,
            commands::dsh::dsh_open_browser,
        ])
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}
