use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

static CONFIG_DIR: Lazy<Mutex<Option<PathBuf>>> = Lazy::new(|| Mutex::new(None));

fn get_app_config_file() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ai-go")
        .join("config.json")
}

pub fn get_data_dir() -> PathBuf {
    let config_dir = CONFIG_DIR.lock().unwrap();
    
    if let Some(dir) = config_dir.as_ref() {
        dir.clone()
    } else {
        let default_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ai-go");
        
        if !default_dir.exists() {
            let _ = fs::create_dir_all(&default_dir);
        }
        
        default_dir
    }
}

fn load_config_from_file() -> Option<PathBuf> {
    let config_file = get_app_config_file();
    
    if !config_file.exists() {
        return None;
    }
    
    match fs::read_to_string(&config_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(path_str) = json.get("dataDir").and_then(|v| v.as_str()) {
                        let path = PathBuf::from(path_str);
                        if path.exists() {
                            return Some(path);
                        }
                    }
                }
                Err(e) => {
                    println!("[CONFIG] 解析配置文件失败: {}", e);
                }
            }
        }
        Err(e) => {
            println!("[CONFIG] 读取配置文件失败: {}", e);
        }
    }
    
    None
}

fn save_config_to_file(data_dir: &PathBuf) -> Result<(), String> {
    let config_file = get_app_config_file();
    
    if let Some(parent) = config_file.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建配置目录失败: {}", e))?;
        }
    }
    
    let config = serde_json::json!({
        "dataDir": data_dir.to_string_lossy().to_string()
    });
    
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("序列化配置失败: {}", e))?;
    
    fs::write(&config_file, json)
        .map_err(|e| format!("写入配置文件失败: {}", e))?;
    
    Ok(())
}

pub fn init_config() {
    if let Some(dir) = load_config_from_file() {
        let mut config_dir = CONFIG_DIR.lock().unwrap();
        *config_dir = Some(dir);
    }
}

#[tauri::command]
pub fn get_data_directory() -> String {
    get_data_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub fn set_data_directory(new_dir: String) -> Result<String, String> {
    let new_path = PathBuf::from(&new_dir);
    
    if !new_path.exists() {
        fs::create_dir_all(&new_path)
            .map_err(|e| format!("创建目录失败: {}", e))?;
    }
    
    save_config_to_file(&new_path)?;
    
    {
        let mut config_dir = CONFIG_DIR.lock().unwrap();
        *config_dir = Some(new_path.clone());
    }

    // 数据目录变更后通知 AI 模块重新加载配置与指标
    crate::ai::reload_for_dir_change();

    Ok(new_dir)
}

#[tauri::command]
pub fn migrate_data_files(old_dir: String, new_dir: String) -> Result<usize, String> {
    let old_path = PathBuf::from(&old_dir);
    let new_path = PathBuf::from(&new_dir);
    
    if !old_path.exists() {
        return Err("源目录不存在".to_string());
    }
    
    if !new_path.exists() {
        fs::create_dir_all(&new_path)
            .map_err(|e| format!("创建目标目录失败: {}", e))?;
    }
    
    let mut migrated_count = 0;
    
    if let Ok(entries) = fs::read_dir(&old_path) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(file_name) = path.file_name() {
                    let fname = file_name.to_string_lossy();
                    if fname.ends_with(".json") || fname.ends_with(".jsonl") {
                        let dest_path = new_path.join(file_name);
                        
                        match fs::copy(&path, &dest_path) {
                            Ok(_) => {
                                let _ = fs::remove_file(&path);
                                migrated_count += 1;
                                println!("[CONFIG] 迁移文件: {:?}", file_name);
                            }
                            Err(e) => {
                                println!("[CONFIG] 迁移文件失败 {:?}: {}", file_name, e);
                            }
                        }
                    }
                }
            }
        }
    }
    
    Ok(migrated_count)
}

#[tauri::command]
pub fn get_data_files_info() -> Result<serde_json::Value, String> {
    let data_dir = get_data_dir();
    
    let mut history_count = 0;
    let mut fields_count = 0;
    let mut db_connections_count = 0;
    let mut llm_count = 0;
    let mut total_size = 0u64;
    
    if let Ok(entries) = fs::read_dir(&data_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(file_name) = path.file_name() {
                    let name = file_name.to_string_lossy().to_string();
                    let is_json = name.ends_with(".json");
                    let is_jsonl = name.ends_with(".jsonl");
                    if is_json || is_jsonl {
                        if name.starts_with("llm_") {
                            llm_count += 1;
                        } else if name.starts_with("fields_") {
                            fields_count += 1;
                        } else if name == "db_connections.json" {
                            db_connections_count += 1;
                        } else if is_json {
                            history_count += 1;
                        }

                        if let Ok(metadata) = fs::metadata(&path) {
                            total_size += metadata.len();
                        }
                    }
                }
            }
        }
    }
    
    Ok(serde_json::json!({
        "historyCount": history_count,
        "fieldsCount": fields_count,
        "dbConnectionsCount": db_connections_count,
        "llmCount": llm_count,
        "totalSize": total_size,
        "directory": data_dir.to_string_lossy().to_string()
    }))
}

fn get_api_test_data_file() -> PathBuf {
    get_data_dir().join("api_test_data.json")
}

#[tauri::command]
pub fn save_api_test_data(key: String, data: serde_json::Value) -> Result<(), String> {
    let data_file = get_api_test_data_file();
    
    let mut all_data: serde_json::Map<String, serde_json::Value> = if data_file.exists() {
        match fs::read_to_string(&data_file) {
            Ok(content) => {
                match serde_json::from_str::<serde_json::Value>(&content) {
                    Ok(json) => {
                        if let Some(obj) = json.as_object() {
                            obj.clone()
                        } else {
                            serde_json::Map::new()
                        }
                    }
                    Err(_) => serde_json::Map::new()
                }
            }
            Err(_) => serde_json::Map::new()
        }
    } else {
        serde_json::Map::new()
    };
    
    all_data.insert(key, data);
    
    let json = serde_json::to_string_pretty(&all_data)
        .map_err(|e| format!("序列化数据失败: {}", e))?;
    
    fs::write(&data_file, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    Ok(())
}

#[tauri::command]
pub fn load_api_test_data(key: String) -> Result<serde_json::Value, String> {
    let data_file = get_api_test_data_file();
    
    if !data_file.exists() {
        return Ok(serde_json::Value::Null);
    }
    
    match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(obj) = json.as_object() {
                        if let Some(value) = obj.get(&key) {
                            Ok(value.clone())
                        } else {
                            Ok(serde_json::Value::Null)
                        }
                    } else {
                        Ok(serde_json::Value::Null)
                    }
                }
                Err(e) => Err(format!("解析数据失败: {}", e))
            }
        }
        Err(e) => Err(format!("读取文件失败: {}", e))
    }
}

#[tauri::command]
pub fn delete_api_test_data(key: String) -> Result<(), String> {
    let data_file = get_api_test_data_file();
    
    if !data_file.exists() {
        return Ok(());
    }
    
    let mut all_data: serde_json::Map<String, serde_json::Value> = match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<serde_json::Value>(&content) {
                Ok(json) => {
                    if let Some(obj) = json.as_object() {
                        obj.clone()
                    } else {
                        return Ok(());
                    }
                }
                Err(_) => return Ok(())
            }
        }
        Err(_) => return Ok(())
    };
    
    all_data.remove(&key);
    
    if all_data.is_empty() {
        let _ = fs::remove_file(&data_file);
    } else {
        let json = serde_json::to_string_pretty(&all_data)
            .map_err(|e| format!("序列化数据失败: {}", e))?;
        
        fs::write(&data_file, json)
            .map_err(|e| format!("写入文件失败: {}", e))?;
    }
    
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnectionConfig {
    pub name: String,
    pub db_type: String,
    pub url: String,
}

fn get_db_connections_file() -> PathBuf {
    get_data_dir().join("db_connections.json")
}

#[tauri::command]
pub fn save_db_connection_config(config: DbConnectionConfig) -> Result<(), String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 保存配置到文件: {:?}", data_file);
    println!("[DB连接配置] 配置名称: {}, 类型: {}", config.name, config.db_type);
    
    let mut configs: Vec<DbConnectionConfig> = if data_file.exists() {
        match fs::read_to_string(&data_file) {
            Ok(content) => {
                match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                    Ok(list) => list,
                    Err(e) => {
                        println!("[DB连接配置] 警告: 解析现有配置失败: {}", e);
                        Vec::new()
                    }
                }
            }
            Err(e) => {
                println!("[DB连接配置] 警告: 读取现有配置失败: {}", e);
                Vec::new()
            }
        }
    } else {
        println!("[DB连接配置] 配置文件不存在，将创建新文件");
        Vec::new()
    };
    
    let existing_index = configs.iter().position(|c| c.name == config.name);
    if let Some(index) = existing_index {
        println!("[DB连接配置] 覆盖已存在的配置: {}", config.name);
        configs[index] = config;
    } else {
        println!("[DB连接配置] 添加新配置: {}", config.name);
        configs.push(config);
    }
    
    let json = serde_json::to_string_pretty(&configs)
        .map_err(|e| format!("序列化数据失败: {}", e))?;
    
    fs::write(&data_file, json)
        .map_err(|e| format!("写入文件失败: {}", e))?;
    
    println!("[DB连接配置] 保存成功，当前共 {} 个配置", configs.len());
    Ok(())
}

#[tauri::command]
pub fn load_db_connection_configs() -> Result<Vec<DbConnectionConfig>, String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 从文件加载配置: {:?}", data_file);
    
    if !data_file.exists() {
        println!("[DB连接配置] 配置文件不存在，返回空列表");
        return Ok(Vec::new());
    }
    
    match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                Ok(configs) => {
                    println!("[DB连接配置] 加载成功，共 {} 个配置", configs.len());
                    Ok(configs)
                },
                Err(e) => {
                    println!("[DB连接配置] 错误: 解析配置文件失败: {}", e);
                    Err(format!("解析数据失败: {}", e))
                }
            }
        }
        Err(e) => {
            println!("[DB连接配置] 错误: 读取配置文件失败: {}", e);
            Err(format!("读取文件失败: {}", e))
        }
    }
}

#[tauri::command]
pub fn delete_db_connection_config(name: String) -> Result<(), String> {
    let data_file = get_db_connections_file();
    println!("[DB连接配置] 删除配置: {}", name);
    println!("[DB连接配置] 配置文件: {:?}", data_file);
    
    if !data_file.exists() {
        println!("[DB连接配置] 配置文件不存在，无需删除");
        return Ok(());
    }
    
    let mut configs: Vec<DbConnectionConfig> = match fs::read_to_string(&data_file) {
        Ok(content) => {
            match serde_json::from_str::<Vec<DbConnectionConfig>>(&content) {
                Ok(list) => list,
                Err(e) => {
                    println!("[DB连接配置] 警告: 解析配置文件失败: {}", e);
                    return Ok(())
                }
            }
        }
        Err(e) => {
            println!("[DB连接配置] 警告: 读取配置文件失败: {}", e);
            return Ok(())
        }
    };
    
    let before_count = configs.len();
    configs.retain(|c| c.name != name);
    let after_count = configs.len();
    
    if before_count == after_count {
        println!("[DB连接配置] 未找到配置: {}", name);
        return Ok(());
    }
    
    println!("[DB连接配置] 已删除配置: {}，剩余 {} 个", name, after_count);
    
    if configs.is_empty() {
        println!("[DB连接配置] 配置列表为空，删除文件: {:?}", data_file);
        let _ = fs::remove_file(&data_file);
    } else {
        let json = serde_json::to_string_pretty(&configs)
            .map_err(|e| format!("序列化数据失败: {}", e))?;
        
        fs::write(&data_file, json)
            .map_err(|e| format!("写入文件失败: {}", e))?;
    }
    
    Ok(())
}
