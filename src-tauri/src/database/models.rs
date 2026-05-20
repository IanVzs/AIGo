use serde::{Deserialize, Serialize};

// 连接数据结构
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseConnection {
    pub id: String,
    pub db_type: String,
    pub name: String,
    pub url: String,
    pub database: Option<String>,
}

// 数据库信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseInfo {
    pub name: String,
    pub tables: Vec<String>,
}

// 表结构字段
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableField {
    pub field: String,
    pub r#type: String,
    pub length: String,
    pub constraints: String,
    pub default: String,
    pub description: String,
}

// 表数据响应
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableDataResponse {
    pub table_name: String,
    pub data: Vec<serde_json::Value>,
    pub total: usize,
    pub total_exact: bool,
}
