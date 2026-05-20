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

/// 上一次成功"枚举"出的库/表列表，按连接 id 缓存（**适用于所有 db type**）。
///
/// 设计意图：
/// - 周期探活只做 cheap 心跳（Redis PING / MySQL `SELECT 1` / PG `SELECT 1`），
///   **不再每 180 秒批量跑 `KEYS dbN:*` / `SHOW DATABASES + SHOW TABLES`**
///   把生产 DB 打爆。
/// - 真正的"库/表列表"由用户主动展开连接树时（`get_databases`）做一次枚举
///   写入这里，探活复用、前端缓存读取。
/// - 用户想看新表？右键 →「刷新」走 `get_databases` 重新刷写本缓存。
static DB_SNAPSHOT: OnceLock<Mutex<HashMap<String, Vec<DatabaseInfo>>>> = OnceLock::new();

fn snapshot_map() -> &'static Mutex<HashMap<String, Vec<DatabaseInfo>>> {
    DB_SNAPSHOT.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cache_databases(connection_id: &str, dbs: Vec<DatabaseInfo>) {
    let mut guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.insert(connection_id.to_string(), dbs);
}

pub fn cached_databases(connection_id: &str) -> Option<Vec<DatabaseInfo>> {
    let guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.get(connection_id).cloned()
}

pub fn clear_cached_databases(connection_id: &str) {
    let mut guard = snapshot_map().lock().unwrap_or_else(|p| p.into_inner());
    guard.remove(connection_id);
}

/// 用 `SCAN` 有界地枚举哪些虚拟 db 前缀（约定 `dbN:`）下存在 key。
///
/// 关键点：
/// - **整个 keyspace 只走一遍**，每个 batch 拿到的 key 客户端就地解析
///   `dbN:` 前缀，把见到的 N 都收下；不再像旧实现那样按 15 个前缀分 15 轮扫，
///   远端 Redis 上 RTT 数十毫秒时旧逻辑会拖到 30 秒+。
/// - 总预算 `max_keys`，到了就停（防止极端 keyspace 拖死）。
/// - **快速退出**：扫了一定量 key 但完全没见过 `dbN:` 前缀，说明该 Redis
///   不用这个命名约定，直接返回 `[db0]`，不再浪费时间。
/// - SCAN 本身非阻塞，每 batch 之间 Redis 可服务其它客户端。
pub fn redis_enumerate_virtual_dbs(
    conn: &mut redis::Connection,
    db_count: i64,
    max_keys: u64,
) -> Vec<DatabaseInfo> {
    use std::collections::BTreeSet;

    const BATCH_COUNT: u64 = 1000;
    const EARLY_EXIT_THRESHOLD: u64 = 5_000;

    let max_db = db_count.max(1);
    let mut found: BTreeSet<i64> = BTreeSet::new();
    found.insert(0);

    let mut cursor: u64 = 0;
    let mut scanned: u64 = 0;

    loop {
        if scanned >= max_keys {
            break;
        }

        let scan: Result<(u64, Vec<String>), _> = redis::cmd("SCAN")
            .arg(cursor)
            .arg("COUNT")
            .arg(BATCH_COUNT)
            .query(conn);

        let (next_cursor, keys) = match scan {
            Ok(v) => v,
            Err(_) => break,
        };

        scanned += keys.len() as u64;
        for k in &keys {
            if let Some(rest) = k.strip_prefix("db") {
                if let Some(colon) = rest.find(':') {
                    if let Ok(n) = rest[..colon].parse::<i64>() {
                        if n >= 1 && n < max_db {
                            found.insert(n);
                        }
                    }
                }
            }
        }

        // 早停 #1：候选 db 全找齐
        if (found.len() as i64) >= max_db {
            break;
        }
        // 早停 #2：扫到一定量都没见过 dbN: —— 该 Redis 多半不用此约定，
        // 没必要再花时间扫剩下的 keyspace
        if scanned >= EARLY_EXIT_THRESHOLD && found.len() == 1 {
            break;
        }
        if next_cursor == 0 {
            break;
        }
        cursor = next_cursor;
    }

    found
        .into_iter()
        .map(|n| DatabaseInfo {
            name: format!("db{}", n),
            tables: vec![],
        })
        .collect()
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

    /// 周期探活：只跑一次 `SELECT 1` 验活。
    ///
    /// 早期实现会对每个连接周期性跑 `SHOW DATABASES` + 对每个用户库再来
    /// `USE` / `SHOW TABLES`——50 个库就是 ~100 条 metadata 查询/3 分钟，
    /// 用户感知不到、但会一直打到生产 MySQL。改成单条 `SELECT 1` 即可
    /// 判断存活；库/表列表用 `get_databases` 维护的快照渲染。
    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String> {
        use mysql::prelude::*;

        let mut conn = ConnectionManager::get_mysql_conn(connection_id)?;
        conn.query_drop("SELECT 1")
            .map_err(|e| format!("MySQL 心跳失败: {}", e))?;

        Ok(cached_databases(connection_id).unwrap_or_default())
    }
}

pub struct PostgresProbe;

impl DbProbe for PostgresProbe {
    fn db_type(&self) -> &'static str {
        "postgres"
    }

    /// 周期探活：默认 db 上跑一次 `SELECT 1` 验活，库/表列表用快照。
    ///
    /// 早期实现每次都查 `pg_database` + `pg_tables`——虽然单次很轻，
    /// 同样属于"用户感知不到的周期查询"。改成 `SELECT 1`，列表交由
    /// 用户主动展开/刷新时的 `get_databases` 维护。
    fn list_databases(&self, connection_id: &str) -> Result<Vec<DatabaseInfo>, String> {
        let conn_info = ConnectionManager::get_connection(connection_id)?;
        let default_db = crate::database::manager::extract_pg_default_db(&conn_info.url)
            .ok_or_else(|| "PG 连接 URL 中必须指定默认数据库名".to_string())?;

        let acquired = ConnectionManager::acquire_pg_conn(connection_id, &default_db)?;
        let mut client = acquired.conn;

        client
            .simple_query("SELECT 1")
            .map_err(|e| format!("PG 心跳失败: {}", e))?;

        Ok(cached_databases(connection_id).unwrap_or_default())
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

        Ok(cached_databases(connection_id).unwrap_or_else(|| {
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
