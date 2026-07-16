pub mod ai;
pub mod ai_metrics;
pub mod commands;
pub mod database;
pub mod probe_scheduler;
pub mod utils;

use commands::init_config;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Must run before Tauri/GTK initializes the event loop (see fn docs).
    #[cfg(target_os = "linux")]
    strip_appmenu_gtk_module();

    init_config();
    crate::ai::init_ai();

    tauri::Builder::default()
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
            commands::migrate_data_files,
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
        ])
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}
