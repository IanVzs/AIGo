use crate::database::{ConnectionManager, DatabaseConnection};

#[tauri::command]
pub fn save_connection(db_type: String, name: String, url: String) -> Result<String, String> {
    let id = format!("{}_{}", db_type, std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs());
    
    let connection = DatabaseConnection {
        id: id.clone(),
        db_type: db_type.clone(),
        name,
        url,
        database: None,
    };
    
    Ok(ConnectionManager::save_connection(connection))
}

#[tauri::command]
pub fn get_connections() -> Vec<DatabaseConnection> {
    ConnectionManager::get_all_connections()
}

/// 内部辅助：根据连接 ID 获取数据库类型，找不到返回 None。
pub fn get_db_type_by_id(connection_id: &str) -> Option<String> {
    ConnectionManager::get_all_connections()
        .into_iter()
        .find(|c| c.id == connection_id)
        .map(|c| c.db_type)
}

#[tauri::command]
pub fn delete_connection(connection_id: String) -> Result<String, String> {
    ConnectionManager::delete_connection(&connection_id)
}

#[tauri::command]
pub async fn reconnect_connection(connection_id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = ConnectionManager::get_connection(&connection_id)?;
        ConnectionManager::delete_pool(&connection_id);

        if conn.db_type == "mysql" {
            let _ = ConnectionManager::get_mysql_conn(&connection_id)?;
        } else if conn.db_type == "redis" {
            let client = ConnectionManager::get_or_create_redis_client(&connection_id)?;
            let _ = client
                .get_connection()
                .map_err(|e| format!("重新连接 Redis 失败: {}", e))?;
        } else {
            return Err("不支持的数据库类型".to_string());
        }

        Ok(format!("连接 {} 已重新连接", conn.name))
    })
    .await
    .map_err(|e| format!("重新连接任务失败: {}", e))?
}
