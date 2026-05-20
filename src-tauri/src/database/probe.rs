/*
 * Copyright (c) 2026 IanVzs. All rights reserved.
 */

//! 后台心跳与表列表刷新模块。
//!
//! 每种数据库类型实现 [`DbProbe`]，由 [`probe_for`] 按 `db_type` 字符串分发。
//! 顶层入口 [`probe_with_recover`] 在第一次失败后自动 drop 池并重试一次，
//! 用于轮询场景的探活。
//!
//! 事件 payload [`ProbeEvent`] 通过 tauri `db-probe-update` 事件 emit 给前端。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

use crate::database::{ConnectionManager, DatabaseInfo};

/// 上一次成功"枚举"出的 Redis 虚拟 db 列表，按连接 id 缓存。
///
/// 设计意图：周期探活只走 PING，**不再每 3 分钟跑一轮 `KEYS dbN:*`**
/// 把 Redis 打爆——`KEYS` 在线上数据库是公认的反模式，会阻塞单线程
/// 服务。真正的"哪些虚拟 db 有数据"由用户主动展开连接树时
/// （`get_databases`）通过 `redis_enumerate_virtual_dbs` 做一次有界 SCAN
/// 写入这里，探活复用即可。
static REDIS_DB_SNAPSHOT: OnceLock<Mutex<HashMap<String, Vec<DatabaseInfo>>>> = OnceLock::new();

fn snapshot_map() -> &'static Mutex<HashMap<String, Vec<DatabaseInfo>>> {
    REDIS_DB_SNAPSHOT.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cache_redis_virtual_dbs(connection_id: &str, dbs: Vec<DatabaseInfo>) {
    let mut guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.insert(connection_id.to_string(), dbs);
}

pub fn cached_redis_virtual_dbs(connection_id: &str) -> Option<Vec<DatabaseInfo>> {
    let guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.get(connection_id).cloned()
}

pub fn clear_cached_redis_virtual_dbs(connection_id: &str) {
    let mut guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.remove(connection_id);
}

/// 用 `SCAN` 有界地枚举哪些虚拟 db 前缀（约定 `dbN:`）下存在 key。
///
/// 对每个候选前缀，**最多扫描 `max_keys` 个 key**——这是项目级的折中：
/// - 真实数据通常分布广泛，一般几百个 key 内就能撞到目标前缀；
/// - 即便撞不到、把所有 batch 都跑完，`SCAN` 也是**非阻塞**的（Redis 在
///   batch 之间可以服务其它客户端），不会像 `KEYS` 那样卡死服务；
/// - 给一个上限避免极端情况下扫满整个亿级 keyspace。
pub fn redis_enumerate_virtual_dbs(
    conn: &mut redis::Connection,
    db_count: i64,
    max_keys: u64,
) -> Vec<DatabaseInfo> {
    let mut databases = vec![DatabaseInfo {
        name: "db0".to_string(),
        tables: vec![],
    }];

    let batch_count: u64 = 1000;
    let max_batches = max_keys.div_ceil(batch_count).max(1);

    for i in 1..db_count {
        let pattern = format!("db{}:*", i);
        let mut cursor: u64 = 0;
        let mut found = false;

        for _ in 0..max_batches {
            let scan: Result<(u64, Vec<String>), _> = redis::cmd("SCAN")
                .arg(cursor)
                .arg("MATCH")
                .arg(&pattern)
                .arg("COUNT")
                .arg(batch_count)
                .query(conn);

            let (next_cursor, keys) = match scan {
                Ok(v) => v,
                Err(_) => break,
            };
            if !keys.is_empty() {
                found = true;
                break;
            }
            if next_cursor == 0 {
                break;
            }
            cursor = next_cursor;
        }

        if found {
            databases.push(DatabaseInfo {
                name: format!("db{}", i),
                tables: vec![],
            });
        }
    }

    databases
}

/// 探活的最终结果。
#[derive(Debug, Clone)]
pub enum ProbeOutcome {
    /// 探活成功，附带刷新后的数据库 / 表列表。
    Healthy { databases: Vec<DatabaseInfo> },
    /// 探活失败，且自动重连也未成功。
    Dead { error: String },
}

/// 各 db_type 提供的探活实现。
///
/// 新增数据库类型时只需新增一个 `XxxProbe` struct 并实现该 trait，
/// 然后在 [`probe_for`] 里注册一行。
pub trait DbProbe: Send + Sync {
    /// 返回该 probe 对应的 `db_type` 字符串（"mysql" / "redis" / ...）。
    fn db_type(&self) -> &'static str;

    /// 探活并返回该连接下的库 / 表列表。
    ///
    /// 实现内部应该走"已带重试"的连接获取接口（例如 `acquire_mysql_conn`），
    /// 但仅靠该接口的内置重试不足以判定 dead——所以 [`probe_with_recover`]
    /// 会在第一次失败后再调用一次本方法（中间会 drop pool）。
    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String>;
}

pub struct MysqlProbe;

impl DbProbe for MysqlProbe {
    fn db_type(&self) -> &'static str {
        "mysql"
    }

    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String> {
        use mysql::prelude::*;

        let mut conn = ConnectionManager::get_mysql_conn(connection_id)?;
        let dbs: Vec<String> = conn
            .query("SHOW DATABASES")
            .map_err(|e| format!("查询数据库列表失败: {}", e))?;

        let mut result = Vec::new();
        for db in dbs {
            if matches!(
                db.as_str(),
                "information_schema" | "mysql" | "performance_schema" | "sys"
            ) {
                continue;
            }
            let use_q = format!("USE `{}`", db);
            if conn.query_drop(&use_q).is_err() {
                continue;
            }
            let tables: Vec<String> = conn.query("SHOW TABLES").unwrap_or_default();
            result.push(DatabaseInfo { name: db, tables });
        }
        Ok(result)
    }
}

pub struct PostgresProbe;

impl DbProbe for PostgresProbe {
    fn db_type(&self) -> &'static str {
        "postgres"
    }

    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String> {
        let conn_info = ConnectionManager::get_connection(connection_id)?;
        let default_db = crate::database::manager::extract_pg_default_db(&conn_info.url)
            .ok_or_else(|| "PG 连接 URL 中必须指定默认数据库名".to_string())?;

        let acquired =
            ConnectionManager::acquire_pg_conn(connection_id, &default_db)?;
        let mut client = acquired.conn;

        // 列所有非模板、允许连接的数据库
        let db_rows = client
            .query(
                "SELECT datname FROM pg_database \
                 WHERE datistemplate = false AND datallowconn = true \
                 ORDER BY datname",
                &[],
            )
            .map_err(|e| format!("查询 PG 数据库列表失败: {}", e))?;
        let db_names: Vec<String> =
            db_rows.iter().map(|r| r.get::<_, String>(0)).collect();

        // 仅对默认 db 预填表列表，其他 db 留空（按设计：lazy 加载）
        let default_tables: Vec<String> = client
            .query(
                "SELECT tablename FROM pg_tables \
                 WHERE schemaname NOT IN ('pg_catalog', 'information_schema') \
                 ORDER BY tablename",
                &[],
            )
            .map_err(|e| format!("查询 PG 表列表失败: {}", e))?
            .iter()
            .map(|r| r.get::<_, String>(0))
            .collect();

        let mut result = Vec::new();
        for name in db_names {
            let tables = if name == default_db {
                default_tables.clone()
            } else {
                vec![]
            };
            result.push(DatabaseInfo { name, tables });
        }
        Ok(result)
    }
}

pub struct RedisProbe;

impl DbProbe for RedisProbe {
    fn db_type(&self) -> &'static str {
        "redis"
    }

    /// 周期探活：只做 PING 验活，**不再扫 key 空间**。
    ///
    /// 早期实现会对每个连接周期性跑 15 条 `KEYS dbN:*`，相当于把
    /// 桌面工具当成 Redis 压测器；这里改为：
    /// - `PING` 一下判断连接存活；
    /// - 数据库列表直接返回 `get_databases` 留下的缓存（首次/用户主动
    ///   展开时才会真做有界 SCAN，见 `redis_enumerate_virtual_dbs`）。
    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String> {
        let acquired = ConnectionManager::acquire_redis_conn(connection_id)?;
        let mut redis_conn = acquired.conn;

        let pong: String = redis::cmd("PING")
            .query(&mut redis_conn)
            .map_err(|e| format!("Redis PING 失败: {}", e))?;
        if pong != "PONG" {
            return Err(format!("Redis PING 返回异常: {}", pong));
        }

        Ok(cached_redis_virtual_dbs(connection_id).unwrap_or_else(|| {
            vec![DatabaseInfo {
                name: "db0".to_string(),
                tables: vec![],
            }]
        }))
    }
}

/// 根据 `db_type` 字符串找对应的 probe 实现。
fn probe_for(db_type: &str) -> Option<Box<dyn DbProbe>> {
    match db_type {
        "mysql" => Some(Box::new(MysqlProbe)),
        "redis" => Some(Box::new(RedisProbe)),
        "postgres" | "postgresql" => Some(Box::new(PostgresProbe)),
        _ => None,
    }
}

/// 顶层入口：探活，失败时 drop 该连接的池缓存后重试一次。
///
/// - 第一次成功 → `Healthy`
/// - 第一次失败 + 第二次成功 → `Healthy`（自愈，调用方无需特殊处理）
/// - 两次都失败 → `Dead`
pub fn probe_with_recover(connection_id: &str) -> ProbeOutcome {
    let conn_info = match ConnectionManager::get_connection(connection_id) {
        Ok(c) => c,
        Err(e) => return ProbeOutcome::Dead { error: e },
    };

    let probe = match probe_for(&conn_info.db_type) {
        Some(p) => p,
        None => {
            return ProbeOutcome::Dead {
                error: format!("不支持的数据库类型: {}", conn_info.db_type),
            }
        }
    };

    match probe.list_databases(connection_id) {
        Ok(dbs) => ProbeOutcome::Healthy { databases: dbs },
        Err(_first_err) => {
            ConnectionManager::delete_pool(connection_id);
            match probe.list_databases(connection_id) {
                Ok(dbs) => ProbeOutcome::Healthy { databases: dbs },
                Err(e) => ProbeOutcome::Dead { error: e },
            }
        }
    }
}

/// 发给前端 `db-probe-update` 事件的 payload。
#[derive(Debug, Clone, Serialize)]
pub struct ProbeEvent {
    pub connection_id: String,
    /// "healthy" | "dead"
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub databases: Option<Vec<DatabaseInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ProbeEvent {
    pub fn from_outcome(connection_id: String, outcome: ProbeOutcome) -> Self {
        match outcome {
            ProbeOutcome::Healthy { databases } => Self {
                connection_id,
                status: "healthy".to_string(),
                databases: Some(databases),
                error: None,
            },
            ProbeOutcome::Dead { error } => Self {
                connection_id,
                status: "dead".to_string(),
                databases: None,
                error: Some(error),
            },
        }
    }
}

/// 发给前端 `db-auto-reconnect` 事件的 payload，仅在用户主动操作触发的重连发生时 emit。
#[derive(Debug, Clone, Serialize)]
pub struct AutoReconnectEvent {
    pub connection_id: String,
    pub success: bool,
    pub message: String,
}
