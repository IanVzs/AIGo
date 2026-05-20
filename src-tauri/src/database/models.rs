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
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TableDataResponse {
    pub table_name: String,
    pub data: Vec<serde_json::Value>,
    pub total: usize,
    pub total_exact: bool,
    /// 该次结果是否在后端被截断（防止 `SELECT * FROM huge_table` 把桌面 OOM）。
    /// `None` 表示与本机制无关；`Some(true)` 表示已截断；`Some(false)` 表示未触发截断。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}
