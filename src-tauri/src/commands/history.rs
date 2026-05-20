use std::fs;
use std::path::PathBuf;

use super::config::get_data_dir;

macro_rules! log {
    ($msg:expr) => {
        println!("[HISTORY] {}", $msg);
    };
    ($fmt:expr, $($arg:tt)*) => {
        println!("[HISTORY] {}", format!($fmt, $($arg)*));
    };
}

fn get_history_dir() -> PathBuf {
    let data_dir = get_data_dir();
    
    if !data_dir.exists() {
        let _ = fs::create_dir_all(&data_dir);
    }
    
    data_dir
}

fn get_history_file(table_key: &str) -> PathBuf {
    get_history_dir().join(format!("{}.json", table_key))
}

#[tauri::command]
pub fn save_pinned_history(table_key: String, history: Vec<serde_json::Value>) -> Result<(), String> {
    let file_path = get_history_file(&table_key);
    
    let json = serde_json::to_string_pretty(&history)
        .map_err(|e| format!("序列化失败: {}", e))?;
    
    fs::write(&file_path, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    log!("[HISTORY] 已保存 {} 条固定历史到: {:?}", history.len(), file_path);
    Ok(())
}

#[tauri::command]
pub fn load_pinned_history(table_key: String) -> Result<Vec<serde_json::Value>, String> {
    let file_path = get_history_file(&table_key);
    
    if !file_path.exists() {
        return Ok(vec![]);
    }
    
    let content = fs::read_to_string(&file_path)
        .map_err(|e| format!("读取文件失败: {}", e))?;
    
    let history: Vec<serde_json::Value> = serde_json::from_str(&content)
        .map_err(|e| format!("解析失败: {}", e))?;
    
    log!("[HISTORY] 已加载 {} 条固定历史从: {:?}", history.len(), file_path);
    Ok(history)
}

#[tauri::command]
pub fn delete_pinned_history(table_key: String) -> Result<(), String> {
    let file_path = get_history_file(&table_key);
    
    if file_path.exists() {
        fs::remove_file(&file_path)
            .map_err(|e| format!("删除文件失败: {}", e))?;
        log!("[HISTORY] 已删除历史文件: {:?}", file_path);
    }
    
    Ok(())
}

fn get_fields_config_file(config_key: &str) -> PathBuf {
    get_history_dir().join(format!("fields_{}.json", config_key))
}

#[tauri::command]
pub fn save_fields_config(config_key: String, config: serde_json::Value) -> Result<(), String> {
    let file_path = get_fields_config_file(&config_key);
    
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("序列化失败: {}", e))?;
    
    fs::write(&file_path, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    log!("[FIELDS] 已保存字段配置到: {:?}", file_path);
    Ok(())
}

#[tauri::command]
pub fn load_fields_config(config_key: String) -> Result<serde_json::Value, String> {
    let file_path = get_fields_config_file(&config_key);
    
    if !file_path.exists() {
        return Ok(serde_json::json!({}));
    }
    
    let content = fs::read_to_string(&file_path)
        .map_err(|e| format!("读取文件失败: {}", e))?;
    
    let config: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("解析失败: {}", e))?;
    
    log!("[FIELDS] 已加载字段配置从: {:?}", file_path);
    Ok(config)
}
