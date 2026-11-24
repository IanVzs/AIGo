use crate::database::{
    extract_pg_default_db, AutoReconnectEvent, ConnectionManager, DatabaseInfo, PgConn,
    TableDataResponse, TableField,
};
use crate::probe_scheduler;
use mysql::prelude::*;
use postgres::SimpleQueryMessage;
use redis::Commands;
use tauri::{AppHandle, Emitter};

macro_rules! log {
    ($msg:expr) => {
        println!("[DATABASE] {}", $msg);
    };
    ($fmt:expr, $($arg:tt)*) => {
        println!("[DATABASE] {}", format!($fmt, $($arg)*));
    };
}

/// 把同步的数据库实现包成 Tauri async command：统一丢到 blocking 线程池，
/// 避免同步 DB 驱动在 tokio worker 上再次 block_on（postgres crate 的经典 panic）。
/// 用法：blocking_db_command!(命令名(参数...) -> Result<...> => 同步实现函数);
macro_rules! blocking_db_command {
    ($name:ident ( $($arg:ident : $ty:ty),* $(,)? ) -> $ret:ty => $inner:ident) => {
        #[tauri::command]
        pub async fn $name($($arg: $ty),*) -> $ret {
            tauri::async_runtime::spawn_blocking(move || $inner($($arg),*))
                .await
                .map_err(|e| format!("任务执行失败: {}", e))?
        }
    };
}

// 用户自由输入 SQL 时，单次查询最多返回 5000 行——防止
// `SELECT * FROM huge_table` 把桌面 webview 撑爆。
// 超出时后端早停，前端显示「已截断」提示。
const QUERY_ROW_CAP: usize = 5000;

// 总行数/总页数只是辅助信息，不是主数据。大表 COUNT(*) 全表扫描可能几分钟甚至
// 更久，因此不再在打开表 / 翻页的主流程里同步跑，而是由前端在数据渲染完成后单独
// 通过 count_sql_rows 后台统计。这里是后台统计的服务端执行上限（10 分钟）：超时后
// 数据库自行中断该查询、释放连接，前端保持「未知总数」。
const COUNT_BG_TIMEOUT_MS: u32 = 600_000;
// 后台 COUNT 可能长时间不返回数据；把该连接的 net 读写超时放宽到比 10 分钟多一点，
// 让客户端愿意等到服务端 MAX_EXECUTION_TIME 到点中断，而不是 10 秒就先断开。
const COUNT_BG_NET_TIMEOUT_SECS: u32 = 660;

/// 用户命令已成功拿到健康连接时，同步前端离线标记。
///
/// 后台 probe 判 dead 后会跳过该连接；如果用户稍后执行 SQL 时直接新建连接成功，
/// `did_reconnect` 可能为 false，但这仍然说明连接已恢复，需要清掉 dead 标记并通知前端。
fn emit_reconnect_event_if_needed(
    app: &AppHandle,
    connection_id: &str,
    did_reconnect: bool,
    message: &str,
) {
    let was_marked_dead = probe_scheduler::clear_dead_marker(connection_id);
    if !did_reconnect && !was_marked_dead {
        return;
    }

    let event = AutoReconnectEvent {
        connection_id: connection_id.to_string(),
        success: true,
        message: message.to_string(),
    };
    if let Err(err) = app.emit("db-auto-reconnect", &event) {
        log!("emit db-auto-reconnect 失败: {}", err);
    }
}

/// 拿 MySQL 连接；如果连接刚恢复，emit `db-auto-reconnect` 事件让前端同步状态。
fn acquire_mysql_for_command(
    app: &AppHandle,
    connection_id: &str,
) -> Result<mysql::PooledConn, String> {
    let acquired = ConnectionManager::acquire_mysql_conn(connection_id)?;
    emit_reconnect_event_if_needed(
        app,
        connection_id,
        acquired.did_reconnect,
        "查询前检测到连接已恢复",
    );
    let mut conn = acquired.conn;
    if let Err(err) = conn.query_drop("SET SESSION net_read_timeout = 10") {
        log!("设置 net_read_timeout 失败，继续使用默认值: {}", err);
    }
    if let Err(err) = conn.query_drop("SET SESSION net_write_timeout = 10") {
        log!("设置 net_write_timeout 失败，继续使用默认值: {}", err);
    }
    Ok(conn)
}

/// 拿 Redis 连接；如果连接刚恢复，emit `db-auto-reconnect` 事件。
fn acquire_redis_for_command(
    app: &AppHandle,
    connection_id: &str,
) -> Result<redis::Connection, String> {
    let acquired = ConnectionManager::acquire_redis_conn(connection_id)?;
    emit_reconnect_event_if_needed(
        app,
        connection_id,
        acquired.did_reconnect,
        "执行命令前检测到 Redis 连接已恢复",
    );
    Ok(acquired.conn)
}

/// 拿 PostgreSQL 连接（按 connection_id + db_name lazy 建立池）；
/// 如果连接刚恢复，emit `db-auto-reconnect` 事件。
fn acquire_pg_for_command(
    app: &AppHandle,
    connection_id: &str,
    db_name: &str,
) -> Result<PgConn, String> {
    let acquired = ConnectionManager::acquire_pg_conn(connection_id, db_name)?;
    emit_reconnect_event_if_needed(
        app,
        connection_id,
        acquired.did_reconnect,
        "查询前检测到 PG 连接已恢复",
    );
    Ok(acquired.conn)
}

fn pg_default_db_of(connection_id: &str) -> Result<String, String> {
    let conn = ConnectionManager::get_connection(connection_id)?;
    extract_pg_default_db(&conn.url)
        .ok_or_else(|| "PG 连接 URL 中必须指定默认数据库名".to_string())
}

fn sql_without_leading_comments(mut sql: &str) -> &str {
    loop {
        let trimmed = sql.trim_start().trim_start_matches(|ch: char| ch == '(' || ch == ';').trim_start();
        if let Some(rest) = trimmed.strip_prefix("--") {
            if let Some(pos) = rest.find('\n') {
                sql = &rest[pos + 1..];
                continue;
            }
            return "";
        }
        if let Some(rest) = trimmed.strip_prefix('#') {
            if let Some(pos) = rest.find('\n') {
                sql = &rest[pos + 1..];
                continue;
            }
            return "";
        }
        if let Some(rest) = trimmed.strip_prefix("/*") {
            if let Some(pos) = rest.find("*/") {
                sql = &rest[pos + 2..];
                continue;
            }
            return "";
        }
        return trimmed;
    }
}

fn first_sql_keyword(sql: &str) -> String {
    sql_without_leading_comments(sql)
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches(|ch: char| !ch.is_ascii_alphabetic())
        .to_uppercase()
}

fn sql_returns_rows(sql: &str) -> bool {
    matches!(
        first_sql_keyword(sql).as_str(),
        "SELECT" | "SHOW" | "DESCRIBE" | "DESC" | "EXPLAIN" | "WITH"
    )
}

/// 判断 SQL 是否能安全地包成派生表用于翻页：
/// `SELECT * FROM (<sql>) AS _aigo_paged LIMIT N OFFSET M`
///
/// 在 MySQL / Lindorm / PostgreSQL 里，只有 `SELECT` 和 `WITH`（CTE 引出的 SELECT）
/// 才是合法的子查询；`SHOW` / `DESC` / `DESCRIBE` / `EXPLAIN` 强行包进去都会被解析器
/// 拒绝（例如 Lindorm 上 `SHOW CREATE TABLE foo` 被包出来直接报语法错误）。
fn sql_can_be_subquery_wrapped(sql: &str) -> bool {
    matches!(first_sql_keyword(sql).as_str(), "SELECT" | "WITH")
}

fn get_databases_inner(
    app: AppHandle,
    connection_id: String,
) -> Result<Vec<DatabaseInfo>, String> {
    log!("开始获取数据库列表: connection_id={}", connection_id);
    
    let conn = ConnectionManager::get_connection(&connection_id)?;
    log!("获取连接成功: db_type={}", conn.db_type);
    
    if conn.db_type == "mysql" {
        log!("开始获取健康数据库连接");
        let start = std::time::Instant::now();
        let mut conn = acquire_mysql_for_command(&app, &connection_id)?;
        log!("获取数据库连接成功: 耗时 {:?}", start.elapsed());
        
        log!("开始查询数据库列表");
        let databases: Vec<String> = conn
            .query("SHOW DATABASES")
            .map_err(|e| format!("查询数据库列表失败: {}", e))?;
        
        let mut database_infos = Vec::new();
        for db_name in databases {
            if db_name == "information_schema" || db_name == "mysql" || db_name == "performance_schema" || db_name == "sys" {
                continue;
            }
            
            let use_db_query = format!("USE `{}`", db_name);
            conn.query_drop(&use_db_query).map_err(|e| format!("切换数据库失败: {}", e))?;
            
            let tables: Vec<String> = conn
                .query("SHOW TABLES")
                .map_err(|e| format!("查询表列表失败: {}", e))?;
            
            database_infos.push(DatabaseInfo {
                name: db_name.clone(),
                tables,
            });
        }

        // 刷新探活路径用的缓存（探活只 SELECT 1，靠这份快照渲染树）。
        crate::database::probe::cache_databases(&connection_id, database_infos.clone());

        Ok(database_infos)
    } else if conn.db_type == "redis" {
        log!("使用 Redis 真实数据");
        let mut redis_conn = acquire_redis_for_command(&app, &connection_id)?;

        let db_count: i64 = redis_conn.get("config:databases").unwrap_or(16);

        // 用单遍 SCAN 枚举存在数据的 dbN: 前缀（远端 Redis 上 RTT 大时旧逻辑能拖到 30s+）。
        // 预算 20k key + 1.5s 挂壁钟兜底；用户主动声明的 db 由下面的合并保证可见，
        // 不依赖完整扫描。
        let mut database_infos = crate::database::probe::redis_enumerate_virtual_dbs(
            &mut redis_conn,
            db_count,
            20_000,
        );

        // 合并用户主动声明的虚拟 db（即便里面还没写过数据也要保留在树里）。
        for declared in crate::database::redis_namespaces::declared_for(&connection_id) {
            if !database_infos.iter().any(|d| d.name == declared) {
                database_infos.push(DatabaseInfo { name: declared, tables: vec![] });
            }
        }
        database_infos.sort_by(|a, b| a.name.cmp(&b.name));

        // 刷新探活路径用的缓存（探活只 PING，靠这份快照渲染树）。
        crate::database::probe::cache_databases(&connection_id, database_infos.clone());

        log!("Redis 虚拟 db 枚举完成: {} 个", database_infos.len());
        Ok(database_infos)
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        let default_db = pg_default_db_of(&connection_id)?;
        let mut client = acquire_pg_for_command(&app, &connection_id, &default_db)?;

        let db_rows = client
            .query(
                "SELECT datname FROM pg_database \
                 WHERE datistemplate = false AND datallowconn = true \
                 ORDER BY datname",
                &[],
            )
            .map_err(|e| format!("查询 PG 数据库列表失败: {}", e))?;
        let db_names: Vec<String> = db_rows
            .iter()
            .map(|r| r.get::<_, String>(0))
            .collect();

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

        // 刷新探活路径用的缓存（探活只 SELECT 1，靠这份快照渲染树）。
        crate::database::probe::cache_databases(&connection_id, result.clone());

        Ok(result)
    } else {
        Err("不支持的数据库类型".to_string())
    }
}

#[tauri::command]
pub async fn get_databases(
    app: AppHandle,
    connection_id: String,
) -> Result<Vec<DatabaseInfo>, String> {
    // postgres / mysql / redis 都是同步阻塞库；放到 blocking 线程池，
    // 否则 async 命令跑在 tokio worker 上，postgres 内部再 block_on 会 panic。
    tauri::async_runtime::spawn_blocking(move || get_databases_inner(app, connection_id))
        .await
        .map_err(|e| format!("任务执行失败: {}", e))?
}

fn get_table_structure_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    table_name: String,
) -> Result<Vec<TableField>, String> {
    log!("开始获取表结构: connection_id={}, db_name={}, table_name={}", connection_id, db_name, table_name);
    
    let conn = ConnectionManager::get_connection(&connection_id)?;
    
    if conn.db_type == "mysql" {
        let mut conn = acquire_mysql_for_command(&app, &connection_id)?;
        
        let use_db_query = format!("USE `{}`", db_name);
        conn.query_drop(&use_db_query).map_err(|e| format!("切换数据库失败: {}", e))?;
        
        let query = format!("SHOW FULL COLUMNS FROM `{}`", table_name);
        let rows: Vec<mysql::Row> = conn.query(query).map_err(|e| format!("查询表结构失败: {}", e))?;
        
        let mut fields = Vec::new();
        for row in rows.iter() {
            let field: String = row.get(0).ok_or("解析表结构失败")?;
            let r#type: String = row.get(1).ok_or("解析表结构失败")?;
            let null: String = row.get(3).ok_or("解析表结构失败")?;
            let key: String = row.get(4).ok_or("解析表结构失败")?;
            let default: Option<String> = row.get_opt(5).ok_or("解析表结构失败")?.map_err(|e| format!("解析表结构失败: {}", e))?;
            let extra: String = row.get(6).ok_or("解析表结构失败")?;
            let comment: Option<String> = row.get_opt(8).ok_or("解析表结构失败")?.map_err(|e| format!("解析表结构失败: {}", e))?;
            
            let (type_name, length) = parse_mysql_type(&r#type);
            
            let mut constraints = Vec::new();
            if key == "PRI" {
                constraints.push("PRIMARY KEY");
            } else if key == "UNI" {
                constraints.push("UNIQUE");
            } else if key == "MUL" {
                constraints.push("MULTIPLE");
            }
            
            if null == "NO" {
                constraints.push("NOT NULL");
            }
            
            if extra.contains("auto_increment") {
                constraints.push("AUTO_INCREMENT");
            }
            
            let default_value = default.unwrap_or_else(|| "NULL".to_string());
            let description = comment.unwrap_or_default();
            
            fields.push(TableField {
                field,
                r#type: type_name,
                length,
                constraints: constraints.join(", "),
                default: default_value,
                description,
            });
        }
        
        Ok(fields)
    } else if conn.db_type == "redis" {
        Ok(vec![
            TableField {
                field: "命令".to_string(),
                r#type: "STRING".to_string(),
                length: "-".to_string(),
                constraints: "".to_string(),
                default: "".to_string(),
                description: "执行的 Redis 命令".to_string(),
            },
            TableField {
                field: "结果".to_string(),
                r#type: "STRING".to_string(),
                length: "-".to_string(),
                constraints: "".to_string(),
                default: "".to_string(),
                description: "命令执行结果".to_string(),
            },
        ])
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        let mut client = acquire_pg_for_command(&app, &connection_id, &db_name)?;
        let rows = client
            .query(
                r#"
                SELECT
                    c.column_name::text,
                    c.data_type::text,
                    c.character_maximum_length,
                    c.is_nullable::text,
                    c.column_default,
                    EXISTS (
                        SELECT 1
                        FROM information_schema.table_constraints tc
                        JOIN information_schema.key_column_usage kcu
                          ON kcu.constraint_name = tc.constraint_name
                         AND kcu.table_schema = tc.table_schema
                         AND kcu.table_name = tc.table_name
                        WHERE tc.constraint_type = 'PRIMARY KEY'
                          AND tc.table_name = c.table_name
                          AND tc.table_schema = c.table_schema
                          AND kcu.column_name = c.column_name
                    ) AS is_primary,
                    d.description AS column_comment
                FROM information_schema.columns c
                LEFT JOIN pg_catalog.pg_class cls
                       ON cls.relname = c.table_name
                      AND cls.relnamespace = (
                          SELECT oid FROM pg_catalog.pg_namespace
                          WHERE nspname = c.table_schema
                      )
                LEFT JOIN pg_catalog.pg_description d
                       ON d.objoid = cls.oid
                      AND d.objsubid = c.ordinal_position
                WHERE c.table_name = $1
                  AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
                ORDER BY c.ordinal_position
                "#,
                &[&table_name],
            )
            .map_err(|e| format!("查询 PG 表结构失败: {}", e))?;

        let mut fields = Vec::new();
        for row in rows.iter() {
            let field: String = row.get(0);
            let data_type: String = row.get(1);
            let char_max_len: Option<i32> = row.get(2);
            let is_nullable: String = row.get(3);
            let default: Option<String> = row.get(4);
            let is_primary: bool = row.get(5);
            let comment: Option<String> = row.get(6);

            let length = char_max_len
                .map(|n| n.to_string())
                .unwrap_or_else(|| "-".to_string());

            let mut constraints = Vec::new();
            if is_primary {
                constraints.push("PRIMARY KEY");
            }
            if is_nullable == "NO" {
                constraints.push("NOT NULL");
            }

            fields.push(TableField {
                field,
                r#type: data_type,
                length,
                constraints: constraints.join(", "),
                default: default.unwrap_or_else(|| "NULL".to_string()),
                description: comment.unwrap_or_default(),
            });
        }
        Ok(fields)
    } else {
        Err("不支持的数据库类型".to_string())
    }
}

#[tauri::command]
pub async fn get_table_structure(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    table_name: String,
) -> Result<Vec<TableField>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_table_structure_inner(app, connection_id, db_name, table_name)
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

fn get_table_data_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    table_name: String,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<TableDataResponse, String> {
    log!("开始获取表数据: connection_id={}, db_name={}, table_name={}", connection_id, db_name, table_name);
    
    let conn = ConnectionManager::get_connection(&connection_id)?;
    
    if conn.db_type == "mysql" {
        let mut conn = acquire_mysql_for_command(&app, &connection_id)?;
        
        let use_db_query = format!("USE `{}`", db_name);
        conn.query_drop(&use_db_query).map_err(|e| format!("切换数据库失败: {}", e))?;
        
        let limit_value = limit.unwrap_or(100);
        let offset_value = offset.unwrap_or(0);
        
        let query = format!("SELECT * FROM `{}` LIMIT {} OFFSET {}", table_name, limit_value, offset_value);
        
        let rows: Vec<mysql::Row> = conn.query(query).map_err(|e| format!("查询执行失败: {}", e))?;

        if rows.is_empty() {
            let count_query = format!("SELECT COUNT(*) FROM `{}`", table_name);
            let total_result = conn.query_first::<usize, _>(count_query).ok().flatten();

            return Ok(TableDataResponse {
                table_name,
                data: vec![],
                total: total_result.unwrap_or(0),
                total_exact: total_result.is_some(),
                truncated: None,
            });
        }

        let first_row = &rows[0];
        let columns = first_row.columns();
        let column_names: Vec<String> = columns.iter().map(|col| col.name_str().to_string()).collect();
        
        let mut result = Vec::new();
        for row in rows.into_iter() {
            let mut map = serde_json::Map::new();
            
            for (col_idx, column_name) in column_names.iter().enumerate() {
                let value = match row.get_opt::<mysql::Value, _>(col_idx) {
                    Some(Ok(v)) => match v {
                        mysql::Value::NULL => serde_json::Value::Null,
                        mysql::Value::Int(i) => serde_json::Value::Number(serde_json::Number::from(i)),
                        mysql::Value::UInt(u) => serde_json::Value::Number(serde_json::Number::from(u)),
                        mysql::Value::Float(f) => serde_json::Value::Number(serde_json::Number::from_f64(f.into()).unwrap_or(serde_json::Number::from(0))),
                        mysql::Value::Double(d) => serde_json::Value::Number(serde_json::Number::from_f64(d).unwrap_or(serde_json::Number::from(0))),
                        mysql::Value::Bytes(b) => {
                            let str_value = String::from_utf8_lossy(&b).to_string();
                            serde_json::Value::String(str_value)
                        },
                        mysql::Value::Date(year, month, day, hour, minute, second, _microsecond) => {
                            let date_str = format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", year, month, day, hour, minute, second);
                            serde_json::Value::String(date_str)
                        }
                        mysql::Value::Time(is_negative, days, hours, minutes, seconds, microseconds) => {
                            let time_str = format!("{}{}d {}h {}m {}s {}us", if is_negative { "-" } else { "" }, days, hours, minutes, seconds, microseconds);
                            serde_json::Value::String(time_str)
                        }
                    },
                    _ => serde_json::Value::Null,
                };
                map.insert(column_name.clone(), value);
            }
            result.push(serde_json::Value::Object(map));
        }
        
        let count_query = format!("SELECT COUNT(*) FROM `{}`", table_name);
        let total_result = conn.query_first::<usize, _>(count_query).ok().flatten();
        let total_value = total_result.unwrap_or(result.len());
        let total_exact = total_result.is_some();

        Ok(TableDataResponse {
            table_name,
            data: result,
            total: total_value,
            total_exact,
            truncated: None,
        })
    } else if conn.db_type == "redis" {
        Ok(TableDataResponse {
            table_name: "redis_console".to_string(),
            data: vec![],
            total: 0,
            total_exact: true,
            truncated: None,
        })
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        let mut client = acquire_pg_for_command(&app, &connection_id, &db_name)?;
        let limit_value = limit.unwrap_or(100);
        let offset_value = offset.unwrap_or(0);
        let table_quoted = quote_pg_ident(&table_name);

        let sql = format!(
            "SELECT * FROM {} LIMIT {} OFFSET {}",
            table_quoted, limit_value, offset_value
        );
        let msgs = client
            .simple_query(&sql)
            .map_err(|e| format!("查询执行失败: {}", e))?;
        let data_rows = pg_simple_rows_to_json(&msgs);

        let count_sql = format!("SELECT COUNT(*) FROM {}", table_quoted);
        let total_pair = client
            .query_one(count_sql.as_str(), &[])
            .ok()
            .and_then(|r| r.try_get::<_, i64>(0).ok())
            .map(|n| n as usize);

        let total = total_pair.unwrap_or(data_rows.len());
        let total_exact = total_pair.is_some();

        Ok(TableDataResponse {
            table_name,
            data: data_rows,
            total,
            total_exact,
            truncated: None,
        })
    } else {
        Err("不支持的数据库类型".to_string())
    }
}

#[tauri::command]
pub async fn get_table_data(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    table_name: String,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<TableDataResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_table_data_inner(app, connection_id, db_name, table_name, limit, offset)
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

/// PG 标识符引用：双引号包裹并对内部双引号转义。
fn quote_pg_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

/// 把 simple_query 的返回值转换为 [{col: val}, ...] 形式。
fn pg_simple_rows_to_json(msgs: &[SimpleQueryMessage]) -> Vec<serde_json::Value> {
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<serde_json::Value> = Vec::new();
    for msg in msgs {
        if let SimpleQueryMessage::Row(row) = msg {
            if columns.is_empty() {
                columns = row.columns().iter().map(|c| c.name().to_string()).collect();
            }
            let mut map = serde_json::Map::new();
            for (i, col) in columns.iter().enumerate() {
                let val = match row.try_get(i).ok().flatten() {
                    Some(s) => serde_json::Value::String(s.to_string()),
                    None => serde_json::Value::Null,
                };
                map.insert(col.clone(), val);
            }
            rows.push(serde_json::Value::Object(map));
        }
    }
    rows
}

fn execute_sql_query_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String,
) -> Result<TableDataResponse, String> {
    log!("开始执行查询: connection_id={}, db_name={}, sql={}", connection_id, db_name, sql);
    
    let conn = ConnectionManager::get_connection(&connection_id)?;
    
    if conn.db_type == "mysql" {
        let mut conn = acquire_mysql_for_command(&app, &connection_id)?;
        
        let use_db_query = format!("USE `{}`", db_name);
        conn.query_drop(&use_db_query).map_err(|e| format!("切换数据库失败: {}", e))?;

        if !sql_returns_rows(&sql) {
            conn.query_drop(&sql).map_err(|e| format!("SQL 执行失败: {}", e))?;
            let affected_rows = conn.affected_rows();
            let last_insert_id = conn.last_insert_id();
            let statement_type = first_sql_keyword(&sql);
            let mut result = serde_json::Map::new();
            result.insert("__aigo_result_type".to_string(), serde_json::Value::String("execution".to_string()));
            result.insert("执行结果".to_string(), serde_json::Value::String("执行成功".to_string()));
            result.insert("语句类型".to_string(), serde_json::Value::String(statement_type));
            result.insert("影响行数".to_string(), serde_json::Value::Number(serde_json::Number::from(affected_rows)));
            let last_insert_id_value = if last_insert_id > 0 {
                serde_json::Value::Number(serde_json::Number::from(last_insert_id))
            } else {
                serde_json::Value::String("无".to_string())
            };
            result.insert("最后插入 ID".to_string(), last_insert_id_value);
            return Ok(TableDataResponse {
                table_name: "execution_result".to_string(),
                data: vec![serde_json::Value::Object(result)],
                total: 1,
                total_exact: true,
                truncated: None,
            });
        }

        // 流式拉取 + 5000 行硬上限：用户手写的 `SELECT * FROM huge_table`
        // 不至于把桌面应用整 OOM；超出时显式告知前端「已截断」。
        // 注意：mysql crate 单行 buffer，break 后剩余行由 QueryResult drop 处理。
        let mut qr = conn
            .query_iter(&sql)
            .map_err(|e| format!("SQL 查询执行失败: {}", e))?;
        let column_names: Vec<String> = qr
            .columns()
            .as_ref()
            .iter()
            .map(|c| c.name_str().to_string())
            .collect();

        let mut result: Vec<serde_json::Value> = Vec::new();
        let mut truncated = false;
        for (i, row_res) in qr.by_ref().enumerate() {
            if i >= QUERY_ROW_CAP {
                truncated = true;
                break;
            }
            let row = row_res.map_err(|e| format!("读取行失败: {}", e))?;
            let mut map = serde_json::Map::new();
            for (col_idx, column_name) in column_names.iter().enumerate() {
                let value = match row.get_opt::<mysql::Value, _>(col_idx) {
                    Some(Ok(v)) => match v {
                        mysql::Value::NULL => serde_json::Value::Null,
                        mysql::Value::Int(i) => serde_json::Value::Number(serde_json::Number::from(i)),
                        mysql::Value::UInt(u) => serde_json::Value::Number(serde_json::Number::from(u)),
                        mysql::Value::Float(f) => serde_json::Value::Number(serde_json::Number::from_f64(f.into()).unwrap_or(serde_json::Number::from(0))),
                        mysql::Value::Double(d) => serde_json::Value::Number(serde_json::Number::from_f64(d).unwrap_or(serde_json::Number::from(0))),
                        mysql::Value::Bytes(b) => {
                            let str_value = String::from_utf8_lossy(&b).to_string();
                            serde_json::Value::String(str_value)
                        },
                        mysql::Value::Date(year, month, day, hour, minute, second, _microsecond) => {
                            let date_str = format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", year, month, day, hour, minute, second);
                            serde_json::Value::String(date_str)
                        }
                        mysql::Value::Time(is_negative, days, hours, minutes, seconds, microseconds) => {
                            let time_str = format!("{}{}d {}h {}m {}s {}us", if is_negative { "-" } else { "" }, days, hours, minutes, seconds, microseconds);
                            serde_json::Value::String(time_str)
                        }
                    },
                    _ => serde_json::Value::Null,
                };
                map.insert(column_name.clone(), value);
            }
            result.push(serde_json::Value::Object(map));
        }
        drop(qr);

        let total = result.len();
        Ok(TableDataResponse {
            table_name: "query_result".to_string(),
            data: result,
            total,
            total_exact: !truncated,
            truncated: Some(truncated),
        })
    } else if conn.db_type == "redis" {
        execute_redis_command(&app, &connection_id, &db_name, &sql)
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        execute_pg_query(&app, &connection_id, &db_name, &sql)
    } else {
        Err("不支持的数据库类型".to_string())
    }
}

#[tauri::command]
pub async fn execute_sql_query(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String,
) -> Result<TableDataResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        execute_sql_query_inner(app, connection_id, db_name, sql)
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

#[tauri::command]
pub async fn generate_sql_from_nl(
    connection_id: String,
    _db_name: String,
    nl: String,
    db_type: Option<String>,
    schema_hint: Option<String>,
) -> Result<String, String> {
    // 推断 db_type：前端未传时按连接配置取
    let effective_db_type = db_type
        .filter(|s| !s.is_empty())
        .or_else(|| {
            crate::commands::connection::get_db_type_by_id(&connection_id)
        })
        .unwrap_or_else(|| "MySQL".to_string());

    // 注意：ai::generate_sql 内部走的是 reqwest::blocking，不能直接在 async 上下文里调，
    // 否则 tokio 会 panic（Cannot drop a runtime in a context where blocking is not allowed）。
    let nl_owned = nl;
    let hint_owned = schema_hint;
    let join_result = tokio::task::spawn_blocking(move || {
        let hint_ref = hint_owned.as_deref().filter(|s| !s.is_empty());
        crate::ai::generate_sql(&nl_owned, &effective_db_type, hint_ref)
    })
    .await
    .map_err(|e| format!("AI 任务执行异常: {}", e))?;

    match join_result {
        Ok((sql, profile_id)) => {
            log!("AI 生成 SQL 成功 (profile: {}): {}", profile_id, sql);
            // 去除 markdown 代码块包裹（保险起见，提示词已说不要 fences，但模型偶尔违规）
            Ok(strip_code_fences(&sql))
        }
        Err(e) => Err(e.to_string()),
    }
}

fn strip_code_fences(s: &str) -> String {
    let t = s.trim();
    if let Some(stripped) = t.strip_prefix("```") {
        let after_first = stripped
            .split_once('\n')
            .map(|(_, rest)| rest)
            .unwrap_or(stripped);
        if let Some(body) = after_first.rsplit_once("```") {
            return body.0.trim().to_string();
        }
    }
    t.to_string()
}

/// 按需拉取某个 PG 数据库的表列表（前端展开"非默认 db"时使用 lazy 加载）。
fn get_pg_tables_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
) -> Result<Vec<String>, String> {
    log!("获取 PG 表列表: connection_id={}, db_name={}", connection_id, db_name);
    let conn = ConnectionManager::get_connection(&connection_id)?;
    if conn.db_type != "postgres" && conn.db_type != "postgresql" {
        return Err("仅 PostgreSQL 连接支持此操作".to_string());
    }

    let mut client = acquire_pg_for_command(&app, &connection_id, &db_name)?;
    let rows = client
        .query(
            "SELECT tablename FROM pg_tables \
             WHERE schemaname NOT IN ('pg_catalog', 'information_schema') \
             ORDER BY tablename",
            &[],
        )
        .map_err(|e| format!("查询 PG 表列表失败: {}", e))?;
    Ok(rows.iter().map(|r| r.get::<_, String>(0)).collect())
}

#[tauri::command]
pub async fn get_pg_tables(
    app: AppHandle,
    connection_id: String,
    db_name: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || get_pg_tables_inner(app, connection_id, db_name))
        .await
        .map_err(|e| format!("任务执行失败: {}", e))?
}

/// 把任意"返回行"的 SQL 包成子查询执行，附带 COUNT(*) 拿总行数。
/// 用于数据 tab 的翻页：无论用户写的 SQL 是 `SELECT *` 还是带 WHERE/ORDER BY 的复杂查询，
/// 翻页都按 "外层 LIMIT/OFFSET 包子查询" 的方式重跑，保证翻页和实际 SQL 状态联动。
fn execute_sql_paged_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String,
    limit: u32,
    offset: u32,
) -> Result<TableDataResponse, String> {
    log!(
        "分页执行: connection_id={}, db_name={}, sql_len={}, limit={}, offset={}",
        connection_id, db_name, sql.len(), limit, offset
    );

    let cleaned = sql.trim().trim_end_matches(';').trim();
    if cleaned.is_empty() {
        return Err("SQL 为空".to_string());
    }
    if !sql_returns_rows(cleaned) {
        return Err("分页执行仅支持 SELECT / WITH / SHOW / EXPLAIN 等返回结果集的语句".to_string());
    }

    let conn = ConnectionManager::get_connection(&connection_id)?;

    if conn.db_type == "mysql" {
        let mut conn = acquire_mysql_for_command(&app, &connection_id)?;
        let use_db_query = format!("USE `{}`", db_name);
        conn.query_drop(&use_db_query)
            .map_err(|e| format!("切换数据库失败: {}", e))?;

        // SHOW / DESC / DESCRIBE / EXPLAIN 不能被包成子查询（强行包会被 MySQL/Lindorm
        // 解析器拒绝），结果集本身也很小，不需要翻页。这里原样直接执行。
        if !sql_can_be_subquery_wrapped(cleaned) {
            return mysql_query_unpaged(&mut conn, cleaned);
        }

        let data_sql = format!(
            "SELECT * FROM ({}) AS `_aigo_paged` LIMIT {} OFFSET {}",
            cleaned, limit, offset
        );

        // 只取当前页数据，立即返回；总行数由前端另开后台请求（count_sql_rows）统计，
        // 不阻塞打开表 / 翻页。这里 total_exact=false 表示"暂未知精确总数"。
        let rows: Vec<mysql::Row> = conn
            .query(data_sql)
            .map_err(|e| format!("分页查询失败: {}", e))?;
        let data = mysql_rows_to_json(rows);
        let data_len = data.len();

        Ok(TableDataResponse {
            table_name: "query_result".to_string(),
            data,
            total: data_len,
            total_exact: false,
            truncated: None,
        })
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        let mut client = acquire_pg_for_command(&app, &connection_id, &db_name)?;

        // PG 这边 SHOW / EXPLAIN 同样不能作为派生表，兜底走直接执行。
        if !sql_can_be_subquery_wrapped(cleaned) {
            return pg_query_unpaged(&mut client, cleaned);
        }

        let data_sql = format!(
            "SELECT * FROM ({}) AS _aigo_paged LIMIT {} OFFSET {}",
            cleaned, limit, offset
        );

        // 同 MySQL 分支：只取当前页，总行数交给后台 count_sql_rows。
        let msgs = client
            .simple_query(&data_sql)
            .map_err(|e| format!("分页查询失败: {}", e))?;
        let data = pg_simple_rows_to_json(&msgs);
        let data_len = data.len();

        Ok(TableDataResponse {
            table_name: "query_result".to_string(),
            data,
            total: data_len,
            total_exact: false,
            truncated: None,
        })
    } else {
        Err("分页执行仅支持 SQL 数据库（MySQL / PostgreSQL）".to_string())
    }
}

/// 后台统计一条"返回行"SQL 的精确总行数（`SELECT COUNT(*) FROM (sql)`）。
///
/// 由前端在数据渲染完成后单独 invoke，与打开表 / 翻页互不阻塞；拿到结果后前端自行
/// 刷新底部总行数与翻页信息。大表全表扫描很慢，这里给 10 分钟的服务端执行上限
/// （MySQL 用 MAX_EXECUTION_TIME 提示 + 放宽 net 超时，PG 用 statement_timeout），
/// 超时或失败一律返回 None，让前端保持"未知总数"，绝不把主线程/UI 卡住。
fn count_sql_rows_inner(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String,
) -> Result<Option<usize>, String> {
    let cleaned = sql.trim().trim_end_matches(';').trim();
    if cleaned.is_empty() {
        return Ok(None);
    }
    // 只有能安全包成派生表的 SELECT / WITH 才能 COUNT；SHOW / DESC / EXPLAIN 之类
    // 包不了子查询，直接放弃统计（这些结果集本身也很小，不需要总数）。
    if !sql_returns_rows(cleaned) || !sql_can_be_subquery_wrapped(cleaned) {
        return Ok(None);
    }

    let conn = ConnectionManager::get_connection(&connection_id)?;

    if conn.db_type == "mysql" {
        let acquired = ConnectionManager::acquire_mysql_conn(&connection_id)?;
        emit_reconnect_event_if_needed(
            &app,
            &connection_id,
            acquired.did_reconnect,
            "统计总数前检测到连接已恢复",
        );
        let mut conn = acquired.conn;
        // 放宽本连接的 net 读写超时（默认命令连接是 10 秒），否则后台 COUNT 还没跑完
        // 客户端就先断线了。不支持该 SET 的引擎会忽略，走引擎自身默认值。
        let _ = conn.query_drop(format!(
            "SET SESSION net_read_timeout = {}",
            COUNT_BG_NET_TIMEOUT_SECS
        ));
        let _ = conn.query_drop(format!(
            "SET SESSION net_write_timeout = {}",
            COUNT_BG_NET_TIMEOUT_SECS
        ));
        conn.query_drop(format!("USE `{}`", db_name))
            .map_err(|e| format!("切换数据库失败: {}", e))?;
        // MAX_EXECUTION_TIME 提示让 MySQL 到点自行中断；不支持该提示的引擎
        // （如部分 Lindorm）会忽略注释，此时由上面的 net 超时兜底（约 11 分钟）。
        let count_sql = format!(
            "SELECT /*+ MAX_EXECUTION_TIME({}) */ COUNT(*) FROM ({}) AS `_aigo_cnt`",
            COUNT_BG_TIMEOUT_MS, cleaned
        );
        let total = conn.query_first::<usize, _>(count_sql).ok().flatten();
        Ok(total)
    } else if conn.db_type == "postgres" || conn.db_type == "postgresql" {
        let mut client = acquire_pg_for_command(&app, &connection_id, &db_name)?;
        let count_sql = format!("SELECT COUNT(*) FROM ({}) AS _aigo_cnt", cleaned);
        // statement_timeout 限定这条 COUNT 的服务端执行时长，超时 PG 自行中断；
        // 连接来自池子，用完无论成败都重置回 0，避免污染后续查询。
        let _ = client.batch_execute(&format!(
            "SET statement_timeout = {}",
            COUNT_BG_TIMEOUT_MS
        ));
        let total = client
            .query_one(count_sql.as_str(), &[])
            .ok()
            .and_then(|r| r.try_get::<_, i64>(0).ok())
            .map(|n| n as usize);
        let _ = client.batch_execute("SET statement_timeout = 0");
        Ok(total)
    } else {
        Ok(None)
    }
}

// 两个命令各自保留独立签名与语义；blocking 线程池的包装由宏统一生成，不重复写函数体。
blocking_db_command!(execute_sql_paged(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String,
    limit: u32,
    offset: u32
) -> Result<TableDataResponse, String> => execute_sql_paged_inner);

blocking_db_command!(count_sql_rows(
    app: AppHandle,
    connection_id: String,
    db_name: String,
    sql: String
) -> Result<Option<usize>, String> => count_sql_rows_inner);

fn mysql_value_to_json(v: mysql::Value) -> serde_json::Value {
    match v {
        mysql::Value::NULL => serde_json::Value::Null,
        mysql::Value::Int(i) => serde_json::Value::Number(serde_json::Number::from(i)),
        mysql::Value::UInt(u) => serde_json::Value::Number(serde_json::Number::from(u)),
        mysql::Value::Float(f) => serde_json::Value::Number(
            serde_json::Number::from_f64(f.into()).unwrap_or_else(|| serde_json::Number::from(0)),
        ),
        mysql::Value::Double(d) => serde_json::Value::Number(
            serde_json::Number::from_f64(d).unwrap_or_else(|| serde_json::Number::from(0)),
        ),
        mysql::Value::Bytes(b) => serde_json::Value::String(String::from_utf8_lossy(&b).to_string()),
        mysql::Value::Date(year, month, day, hour, minute, second, _us) => {
            serde_json::Value::String(format!(
                "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
                year, month, day, hour, minute, second
            ))
        }
        mysql::Value::Time(neg, days, hours, minutes, seconds, microseconds) => {
            serde_json::Value::String(format!(
                "{}{}d {}h {}m {}s {}us",
                if neg { "-" } else { "" },
                days,
                hours,
                minutes,
                seconds,
                microseconds
            ))
        }
    }
}

fn mysql_rows_to_json(rows: Vec<mysql::Row>) -> Vec<serde_json::Value> {
    let column_names: Vec<String> = match rows.first() {
        Some(first) => first
            .columns()
            .iter()
            .map(|c| c.name_str().to_string())
            .collect(),
        None => return Vec::new(),
    };
    let mut result = Vec::with_capacity(rows.len());
    for row in rows.into_iter() {
        let mut map = serde_json::Map::new();
        for (idx, name) in column_names.iter().enumerate() {
            let v = match row.get_opt::<mysql::Value, _>(idx) {
                Some(Ok(v)) => mysql_value_to_json(v),
                _ => serde_json::Value::Null,
            };
            map.insert(name.clone(), v);
        }
        result.push(serde_json::Value::Object(map));
    }
    result
}

/// 不包装 / 不分页地原样执行一条 MySQL 查询（流式拉行 + QUERY_ROW_CAP 上限）。
/// 用于 `SHOW` / `DESC` / `EXPLAIN` 这类不能作为子查询的语句走 `execute_sql_paged` 时的兜底。
fn mysql_query_unpaged(
    conn: &mut mysql::PooledConn,
    sql: &str,
) -> Result<TableDataResponse, String> {
    let mut qr = conn
        .query_iter(sql)
        .map_err(|e| format!("SQL 查询执行失败: {}", e))?;
    let column_names: Vec<String> = qr
        .columns()
        .as_ref()
        .iter()
        .map(|c| c.name_str().to_string())
        .collect();

    let mut result: Vec<serde_json::Value> = Vec::new();
    let mut truncated = false;
    for (i, row_res) in qr.by_ref().enumerate() {
        if i >= QUERY_ROW_CAP {
            truncated = true;
            break;
        }
        let row = row_res.map_err(|e| format!("读取行失败: {}", e))?;
        let mut map = serde_json::Map::new();
        for (col_idx, column_name) in column_names.iter().enumerate() {
            let v = match row.get_opt::<mysql::Value, _>(col_idx) {
                Some(Ok(v)) => mysql_value_to_json(v),
                _ => serde_json::Value::Null,
            };
            map.insert(column_name.clone(), v);
        }
        result.push(serde_json::Value::Object(map));
    }
    drop(qr);

    let total = result.len();
    Ok(TableDataResponse {
        table_name: "query_result".to_string(),
        data: result,
        total,
        total_exact: !truncated,
        truncated: Some(truncated),
    })
}

/// 不包装 / 不分页地原样执行一条 PostgreSQL 查询（QUERY_ROW_CAP 上限）。
/// 用于 `SHOW` / `EXPLAIN` 这类不能作为子查询的语句走 `execute_sql_paged` 时的兜底。
fn pg_query_unpaged(client: &mut PgConn, sql: &str) -> Result<TableDataResponse, String> {
    let msgs = client
        .simple_query(sql)
        .map_err(|e| format!("SQL 执行失败: {}", e))?;
    let mut data = pg_simple_rows_to_json(&msgs);
    let truncated = data.len() > QUERY_ROW_CAP;
    if truncated {
        data.truncate(QUERY_ROW_CAP);
    }
    let total = data.len();
    Ok(TableDataResponse {
        table_name: "query_result".to_string(),
        data,
        total,
        total_exact: !truncated,
        truncated: Some(truncated),
    })
}

fn execute_pg_query(
    app: &AppHandle,
    connection_id: &str,
    db_name: &str,
    sql: &str,
) -> Result<TableDataResponse, String> {
    let mut client = acquire_pg_for_command(app, connection_id, db_name)?;

    let msgs = client
        .simple_query(sql)
        .map_err(|e| format!("SQL 执行失败: {}", e))?;

    let returns_rows = sql_returns_rows(sql);

    if !returns_rows {
        let mut affected: u64 = 0;
        for msg in &msgs {
            if let SimpleQueryMessage::CommandComplete(n) = msg {
                affected = *n;
            }
        }
        let statement_type = first_sql_keyword(sql);
        let mut result = serde_json::Map::new();
        result.insert(
            "__aigo_result_type".to_string(),
            serde_json::Value::String("execution".to_string()),
        );
        result.insert(
            "执行结果".to_string(),
            serde_json::Value::String("执行成功".to_string()),
        );
        result.insert(
            "语句类型".to_string(),
            serde_json::Value::String(statement_type),
        );
        result.insert(
            "影响行数".to_string(),
            serde_json::Value::Number(serde_json::Number::from(affected)),
        );
        result.insert(
            "最后插入 ID".to_string(),
            serde_json::Value::String("无".to_string()),
        );
        return Ok(TableDataResponse {
            table_name: "execution_result".to_string(),
            data: vec![serde_json::Value::Object(result)],
            total: 1,
            total_exact: true,
            truncated: None,
        });
    }

    // PG simple_query 一次返回所有 msgs；为防 OOM，结果转换后再做 5000 行截断。
    // 真要彻底流式，得换 client.query_raw + 早停（后续可再迭代）。
    let mut data = pg_simple_rows_to_json(&msgs);
    let truncated = data.len() > QUERY_ROW_CAP;
    if truncated {
        data.truncate(QUERY_ROW_CAP);
    }
    let total = data.len();
    Ok(TableDataResponse {
        table_name: "query_result".to_string(),
        data,
        total,
        total_exact: !truncated,
        truncated: Some(truncated),
    })
}

fn execute_redis_command(
    app: &AppHandle,
    connection_id: &str,
    _db_name: &str,
    command: &str,
) -> Result<TableDataResponse, String> {
    log!("执行 Redis 命令: {}", command);
    
    let mut conn = acquire_redis_for_command(app, connection_id)?;
    
    let parts: Vec<&str> = command.split_whitespace().collect();
    if parts.is_empty() {
        return Err("命令不能为空".to_string());
    }
    
    let cmd_name = parts[0].to_uppercase();
    let args: Vec<&str> = parts[1..].to_vec();
    
    let result_value = match cmd_name.as_str() {
        "SET" => {
            if args.len() < 2 {
                return Err("SET 命令需要至少 2 个参数: SET key value".to_string());
            }
            let key = args[0];
            let value = args[1..].join(" ");
            let _: () = conn.set(key, value).map_err(|e| format!("SET 失败: {}", e))?;
            "OK".to_string()
        }
        "GET" => {
            if args.is_empty() {
                return Err("GET 命令需要 1 个参数: GET key".to_string());
            }
            let result: Option<String> = conn.get(args[0]).map_err(|e| format!("GET 失败: {}", e))?;
            result.unwrap_or_else(|| "(nil)".to_string())
        }
        "DEL" => {
            if args.is_empty() {
                return Err("DEL 命令需要至少 1 个参数: DEL key [key ...]".to_string());
            }
            let keys: Vec<&str> = args.to_vec();
            let count: i64 = conn.del(&keys).map_err(|e| format!("DEL 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "KEYS" => {
            if args.is_empty() {
                return Err("KEYS 命令需要 1 个参数: KEYS pattern".to_string());
            }
            let keys: Vec<String> = redis::cmd("KEYS")
                .arg(args[0])
                .query(&mut conn)
                .map_err(|e| format!("KEYS 失败: {}", e))?;
            if keys.is_empty() {
                "(empty list)".to_string()
            } else {
                keys.iter()
                    .enumerate()
                    .map(|(i, k)| format!("{}) \"{}\"", i + 1, k))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        "EXISTS" => {
            if args.is_empty() {
                return Err("EXISTS 命令需要至少 1 个参数: EXISTS key [key ...]".to_string());
            }
            let count: i64 = conn.exists(&args).map_err(|e| format!("EXISTS 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "INCR" | "INCRBY" => {
            if args.is_empty() {
                return Err(format!("{} 命令需要参数", cmd_name));
            }
            let result: i64 = if cmd_name == "INCR" {
                conn.incr(args[0], 1).map_err(|e| format!("INCR 失败: {}", e))?
            } else {
                if args.len() < 2 {
                    return Err("INCRBY 命令需要 2 个参数: INCRBY key increment".to_string());
                }
                let incr: i64 = args[1].parse().map_err(|_| "增量必须是整数")?;
                conn.incr(args[0], incr).map_err(|e| format!("INCRBY 失败: {}", e))?
            };
            format!("(integer) {}", result)
        }
        "DECR" | "DECRBY" => {
            if args.is_empty() {
                return Err(format!("{} 命令需要参数", cmd_name));
            }
            let result: i64 = if cmd_name == "DECR" {
                conn.decr(args[0], 1).map_err(|e| format!("DECR 失败: {}", e))?
            } else {
                if args.len() < 2 {
                    return Err("DECRBY 命令需要 2 个参数: DECRBY key decrement".to_string());
                }
                let decr: i64 = args[1].parse().map_err(|_| "减量必须是整数")?;
                conn.decr(args[0], decr).map_err(|e| format!("DECRBY 失败: {}", e))?
            };
            format!("(integer) {}", result)
        }
        "LPUSH" => {
            if args.len() < 2 {
                return Err("LPUSH 命令需要至少 2 个参数: LPUSH key value [value ...]".to_string());
            }
            let values: Vec<&str> = args[1..].to_vec();
            let count: i64 = conn.lpush(args[0], &values).map_err(|e| format!("LPUSH 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "RPUSH" => {
            if args.len() < 2 {
                return Err("RPUSH 命令需要至少 2 个参数: RPUSH key value [value ...]".to_string());
            }
            let values: Vec<&str> = args[1..].to_vec();
            let count: i64 = conn.rpush(args[0], &values).map_err(|e| format!("RPUSH 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "LPOP" => {
            if args.is_empty() {
                return Err("LPOP 命令需要 1 个参数: LPOP key".to_string());
            }
            let result: Option<String> = conn.lpop(args[0], None).map_err(|e| format!("LPOP 失败: {}", e))?;
            result.unwrap_or_else(|| "(nil)".to_string())
        }
        "RPOP" => {
            if args.is_empty() {
                return Err("RPOP 命令需要 1 个参数: RPOP key".to_string());
            }
            let result: Option<String> = conn.rpop(args[0], None).map_err(|e| format!("RPOP 失败: {}", e))?;
            result.unwrap_or_else(|| "(nil)".to_string())
        }
        "LRANGE" => {
            if args.len() < 3 {
                return Err("LRANGE 命令需要 3 个参数: LRANGE key start stop".to_string());
            }
            let start: isize = args[1].parse().map_err(|_| "start 必须是整数")?;
            let stop: isize = args[2].parse().map_err(|_| "stop 必须是整数")?;
            let result: Vec<String> = conn.lrange(args[0], start, stop).map_err(|e| format!("LRANGE 失败: {}", e))?;
            if result.is_empty() {
                "(empty list)".to_string()
            } else {
                result.iter()
                    .enumerate()
                    .map(|(i, v)| format!("{}) \"{}\"", i + 1, v))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        "HSET" => {
            if args.len() < 3 {
                return Err("HSET 命令需要至少 3 个参数: HSET key field value".to_string());
            }
            let count: i64 = conn.hset(args[0], args[1], args[2..].join(" ")).map_err(|e| format!("HSET 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "HGET" => {
            if args.len() < 2 {
                return Err("HGET 命令需要 2 个参数: HGET key field".to_string());
            }
            let result: Option<String> = conn.hget(args[0], args[1]).map_err(|e| format!("HGET 失败: {}", e))?;
            result.unwrap_or_else(|| "(nil)".to_string())
        }
        "HGETALL" => {
            if args.is_empty() {
                return Err("HGETALL 命令需要 1 个参数: HGETALL key".to_string());
            }
            let result: std::collections::HashMap<String, String> = conn.hgetall(args[0]).map_err(|e| format!("HGETALL 失败: {}", e))?;
            if result.is_empty() {
                "(empty hash)".to_string()
            } else {
                result.iter()
                    .enumerate()
                    .map(|(i, (k, v))| format!("{}) \"{}\"\n   \"{}\"", i * 2 + 1, k, v))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        "SADD" => {
            if args.len() < 2 {
                return Err("SADD 命令需要至少 2 个参数: SADD key member [member ...]".to_string());
            }
            let members: Vec<&str> = args[1..].to_vec();
            let count: i64 = conn.sadd(args[0], &members).map_err(|e| format!("SADD 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "SMEMBERS" => {
            if args.is_empty() {
                return Err("SMEMBERS 命令需要 1 个参数: SMEMBERS key".to_string());
            }
            let result: std::collections::HashSet<String> = conn.smembers(args[0]).map_err(|e| format!("SMEMBERS 失败: {}", e))?;
            if result.is_empty() {
                "(empty set)".to_string()
            } else {
                result.iter()
                    .enumerate()
                    .map(|(i, m)| format!("{}) \"{}\"", i + 1, m))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        "TTL" => {
            if args.is_empty() {
                return Err("TTL 命令需要 1 个参数: TTL key".to_string());
            }
            let ttl: i64 = conn.ttl(args[0]).map_err(|e| format!("TTL 失败: {}", e))?;
            format!("(integer) {}", ttl)
        }
        "EXPIRE" => {
            if args.len() < 2 {
                return Err("EXPIRE 命令需要 2 个参数: EXPIRE key seconds".to_string());
            }
            let seconds: i64 = args[1].parse().map_err(|_| "seconds 必须是整数")?;
            let result: i64 = conn.expire(args[0], seconds).map_err(|e| format!("EXPIRE 失败: {}", e))?;
            format!("(integer) {}", result)
        }
        "TYPE" => {
            if args.is_empty() {
                return Err("TYPE 命令需要 1 个参数: TYPE key".to_string());
            }
            let type_str: String = redis::cmd("TYPE")
                .arg(args[0])
                .query(&mut conn)
                .map_err(|e| format!("TYPE 失败: {}", e))?;
            type_str
        }
        "PING" => {
            let result: String = redis::cmd("PING")
                .query(&mut conn)
                .map_err(|e| format!("PING 失败: {}", e))?;
            result
        }
        "DBSIZE" => {
            let count: i64 = redis::cmd("DBSIZE")
                .query(&mut conn)
                .map_err(|e| format!("DBSIZE 失败: {}", e))?;
            format!("(integer) {}", count)
        }
        "FLUSHDB" => {
            let _: () = redis::cmd("FLUSHDB")
                .query(&mut conn)
                .map_err(|e| format!("FLUSHDB 失败: {}", e))?;
            "OK".to_string()
        }
        "INFO" => {
            let info: String = redis::cmd("INFO")
                .arg(args.first().unwrap_or(&""))
                .query(&mut conn)
                .map_err(|e| format!("INFO 失败: {}", e))?;
            info
        }
        _ => {
            let mut cmd = redis::cmd(&cmd_name);
            for arg in args {
                cmd.arg(arg);
            }
            let result: redis::Value = cmd.query(&mut conn).map_err(|e| format!("命令执行失败: {}", e))?;
            format!("{:?}", result)
        }
    };
    
    let data = vec![
        serde_json::json!({
            "命令": command,
            "结果": result_value
        })
    ];
    
    Ok(TableDataResponse {
        table_name: "redis_result".to_string(),
        data,
        total: 1,
        total_exact: true,
        truncated: None,
    })
}

#[tauri::command]
pub async fn add_redis_database(connection_id: String, db_name: String) -> Result<String, String> {
    log!("添加 Redis 虚拟数据库: connection_id={}, db_name={}", connection_id, db_name);

    let conn = ConnectionManager::get_connection(&connection_id)?;
    if conn.db_type != "redis" {
        return Err("只有 Redis 连接支持此操作".to_string());
    }

    // 持久化用户声明（解决"建空库 → 刷新就消失 → 没法操作"的死循环）
    crate::database::redis_namespaces::declare(&connection_id, &db_name)?;

    // 顺手刷新探活用的快照缓存：把新库立刻加到树里，不必等下一次 get_databases
    let trimmed = db_name.trim().to_string();
    let mut current = crate::database::probe::cached_databases(&connection_id)
        .unwrap_or_else(|| vec![DatabaseInfo {
            name: "db0".to_string(),
            tables: vec![],
        }]);
    if !current.iter().any(|d| d.name == trimmed) {
        current.push(DatabaseInfo { name: trimmed.clone(), tables: vec![] });
        current.sort_by(|a, b| a.name.cmp(&b.name));
        crate::database::probe::cache_databases(&connection_id, current);
    }

    Ok(format!("数据库 {} 已添加", trimmed))
}

#[tauri::command]
pub async fn remove_redis_database(
    connection_id: String,
    db_name: String,
) -> Result<(), String> {
    log!("移除 Redis 虚拟数据库声明: connection_id={}, db_name={}", connection_id, db_name);

    let conn = ConnectionManager::get_connection(&connection_id)?;
    if conn.db_type != "redis" {
        return Err("只有 Redis 连接支持此操作".to_string());
    }

    crate::database::redis_namespaces::undeclare(&connection_id, &db_name)?;

    // 同步把这条从快照里拿掉
    if let Some(mut current) = crate::database::probe::cached_databases(&connection_id) {
        current.retain(|d| d.name != db_name);
        crate::database::probe::cache_databases(&connection_id, current);
    }
    Ok(())
}

fn parse_mysql_type(type_str: &str) -> (String, String) {
    if type_str.contains('(') {
        let parts: Vec<&str> = type_str.split('(').collect();
        let type_name = parts[0].to_string();
        let length = parts[1].trim_end_matches(')').to_string();
        (type_name, length)
    } else {
        (type_str.to_string(), "-".to_string())
    }
}
