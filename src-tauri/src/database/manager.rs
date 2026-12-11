use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::database::DatabaseConnection;
use mysql::prelude::Queryable;
use mysql::{OptsBuilder, Pool, PoolConstraints, PoolOpts, PooledConn};
use native_tls::TlsConnector;
use postgres_native_tls::MakeTlsConnector;
use r2d2_postgres::PostgresConnectionManager;
use redis::Client as RedisClient;

const MYSQL_TCP_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MYSQL_TCP_KEEPALIVE_MS: u32 = 5_000;
#[cfg(target_os = "linux")]
const MYSQL_TCP_USER_TIMEOUT_MS: u32 = 15_000;

// 桌面工具尺寸：每个连接最多 4 个长连接到 MySQL 服务端（默认会到 100，
// 配几个连接就轻松上千，对生产 MySQL 是负担）。与 PG 的 `PG_POOL_MAX_SIZE` 对齐。
const MYSQL_POOL_MIN_SIZE: usize = 1;
const MYSQL_POOL_MAX_SIZE: usize = 4;

const PG_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const PG_KEEPALIVE_IDLE: Duration = Duration::from_secs(5);
#[cfg(target_os = "linux")]
const PG_TCP_USER_TIMEOUT: Duration = Duration::from_secs(15);
const PG_POOL_MAX_SIZE: u32 = 2;
const PG_POOL_GET_TIMEOUT: Duration = Duration::from_secs(5);

pub type PgPool = r2d2::Pool<PostgresConnectionManager<MakeTlsConnector>>;
pub type PgConn = r2d2::PooledConnection<PostgresConnectionManager<MakeTlsConnector>>;

/// 拿连接的结果：成功的同时告知调用方"是否触发过自动重连"
pub struct ConnAcquired<T> {
    pub conn: T,
    pub did_reconnect: bool,
}

fn pg_key(connection_id: &str, db_name: &str) -> String {
    format!("{}|{}", connection_id, db_name)
}

/// 从 PG 连接 URL 中解析出默认 dbname。
pub fn extract_pg_default_db(url: &str) -> Option<String> {
    let config: postgres::Config = url.parse().ok()?;
    config.get_dbname().map(|s| s.to_string())
}

static CONNECTIONS: OnceLock<Mutex<HashMap<String, DatabaseConnection>>> = OnceLock::new();
static MYSQL_POOLS: OnceLock<Mutex<HashMap<String, Pool>>> = OnceLock::new();
static REDIS_CLIENTS: OnceLock<Mutex<HashMap<String, RedisClient>>> = OnceLock::new();
static PG_POOLS: OnceLock<Mutex<HashMap<String, PgPool>>> = OnceLock::new();

pub struct ConnectionManager;

impl ConnectionManager {
    pub fn get_connections_map() -> &'static Mutex<HashMap<String, DatabaseConnection>> {
        CONNECTIONS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn get_mysql_pools_map() -> &'static Mutex<HashMap<String, Pool>> {
        MYSQL_POOLS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn get_redis_clients_map() -> &'static Mutex<HashMap<String, RedisClient>> {
        REDIS_CLIENTS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn get_pg_pools_map() -> &'static Mutex<HashMap<String, PgPool>> {
        PG_POOLS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn save_connection(connection: DatabaseConnection) -> String {
        let id = connection.id.clone();
        Self::get_connections_map()
            .lock()
            .unwrap()
            .insert(id.clone(), connection);
        id
    }

    pub fn get_all_connections() -> Vec<DatabaseConnection> {
        Self::get_connections_map()
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect()
    }

    pub fn delete_connection(connection_id: &str) -> Result<String, String> {
        let mut connections = Self::get_connections_map().lock().unwrap();
        if let Some(conn) = connections.remove(connection_id) {
            let mut mysql_pools = Self::get_mysql_pools_map().lock().unwrap();
            mysql_pools.remove(connection_id);
            let mut redis_clients = Self::get_redis_clients_map().lock().unwrap();
            redis_clients.remove(connection_id);
            let mut pg_pools = Self::get_pg_pools_map().lock().unwrap();
            pg_pools.retain(|k, _| !k.starts_with(&format!("{}|", connection_id)));
            // 同步清掉 Redis 虚拟 db 快照与用户声明，避免下次添加同名连接时拿到旧数据。
            crate::database::probe::clear_cached_databases(connection_id);
            crate::database::redis_namespaces::clear_connection(connection_id);
            Ok(format!("连接 {} 已断开", conn.name))
        } else {
            Err("连接不存在".to_string())
        }
    }

    pub fn get_connection(connection_id: &str) -> Result<DatabaseConnection, String> {
        let connections = Self::get_connections_map().lock().unwrap();
        connections
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "连接不存在".to_string())
    }

    pub fn get_or_create_mysql_pool(connection_id: &str) -> Result<Pool, String> {
        let connections = Self::get_connections_map().lock().unwrap();
        let conn = connections
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "连接不存在".to_string())?;
        
        {
            let pools = Self::get_mysql_pools_map().lock().unwrap();
            if let Some(pool) = pools.get(connection_id) {
                return Ok(pool.clone());
            }
        }
        
        drop(connections);
        let opts = mysql::Opts::from_url(&conn.url)
            .map_err(|e| format!("连接 URL 解析失败: {}", e))?;
        let pool_constraints =
            PoolConstraints::new(MYSQL_POOL_MIN_SIZE, MYSQL_POOL_MAX_SIZE)
                .expect("MYSQL_POOL_MIN_SIZE 必须 <= MYSQL_POOL_MAX_SIZE");
        let opts = OptsBuilder::from_opts(opts)
            .tcp_connect_timeout(Some(MYSQL_TCP_CONNECT_TIMEOUT))
            .tcp_keepalive_time_ms(Some(MYSQL_TCP_KEEPALIVE_MS))
            .pool_opts(PoolOpts::default().with_constraints(pool_constraints));
        #[cfg(target_os = "linux")]
        let opts = opts.tcp_user_timeout_ms(Some(MYSQL_TCP_USER_TIMEOUT_MS));
        let pool = mysql::Pool::new(opts)
            .map_err(|e| format!("连接数据库失败: {}", e))?;
        
        let mut pools = Self::get_mysql_pools_map().lock().unwrap();
        pools.insert(connection_id.to_string(), pool.clone());
        
        Ok(pool)
    }

    pub fn get_mysql_conn(connection_id: &str) -> Result<PooledConn, String> {
        Self::acquire_mysql_conn(connection_id).map(|a| a.conn)
    }

    /// 拿 MySQL 连接，附带"是否经历过一次自动重连"的标志。
    pub fn acquire_mysql_conn(connection_id: &str) -> Result<ConnAcquired<PooledConn>, String> {
        let mut last_error = None;

        for attempt in 0..2 {
            let pool = Self::get_or_create_mysql_pool(connection_id)?;
            match pool.get_conn() {
                Ok(mut conn) => {
                    if let Err(err) = conn.query_drop("SELECT 1") {
                        last_error = Some(format!("数据库连接校验失败: {}", err));
                        Self::drop_mysql_pool(connection_id);
                        if attempt == 0 {
                            continue;
                        }
                    } else {
                        return Ok(ConnAcquired { conn, did_reconnect: attempt > 0 });
                    }
                }
                Err(err) => {
                    last_error = Some(format!("获取连接失败: {}", err));
                    Self::drop_mysql_pool(connection_id);
                    if attempt == 0 {
                        continue;
                    }
                }
            }
        }

        Err(last_error.unwrap_or_else(|| "获取连接失败".to_string()))
    }

    pub fn get_or_create_redis_client(connection_id: &str) -> Result<RedisClient, String> {
        let connections = Self::get_connections_map().lock().unwrap();
        let conn = connections
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "连接不存在".to_string())?;
        
        {
            let clients = Self::get_redis_clients_map().lock().unwrap();
            if let Some(client) = clients.get(connection_id) {
                return Ok(client.clone());
            }
        }
        
        drop(connections);
        let client = RedisClient::open(conn.url.as_str())
            .map_err(|e| format!("创建 Redis 客户端失败: {}", e))?;
        
        let mut clients = Self::get_redis_clients_map().lock().unwrap();
        clients.insert(connection_id.to_string(), client.clone());
        
        Ok(client)
    }

    /// 拿 Redis 连接（每次新建短连），用 PING 验活；失败时丢弃缓存的 client 并重试一次。
    pub fn acquire_redis_conn(connection_id: &str) -> Result<ConnAcquired<redis::Connection>, String> {
        let mut last_error: Option<String> = None;

        for attempt in 0..2 {
            let client = Self::get_or_create_redis_client(connection_id)?;
            match client.get_connection() {
                Ok(mut conn) => {
                    let ping: redis::RedisResult<String> = redis::cmd("PING").query(&mut conn);
                    match ping {
                        Ok(_) => {
                            return Ok(ConnAcquired { conn, did_reconnect: attempt > 0 });
                        }
                        Err(err) => {
                            last_error = Some(format!("Redis 连接校验失败: {}", err));
                            Self::drop_redis_client(connection_id);
                            if attempt == 0 {
                                continue;
                            }
                        }
                    }
                }
                Err(err) => {
                    last_error = Some(format!("获取 Redis 连接失败: {}", err));
                    Self::drop_redis_client(connection_id);
                    if attempt == 0 {
                        continue;
                    }
                }
            }
        }

        Err(last_error.unwrap_or_else(|| "获取 Redis 连接失败".to_string()))
    }

    /// 构建带超时与 keepalive 的 PG Config，可选覆盖 dbname。
    fn build_pg_config(url: &str, db_name: Option<&str>) -> Result<postgres::Config, String> {
        let mut config: postgres::Config = url
            .parse()
            .map_err(|e: postgres::Error| format!("PG 连接 URL 解析失败: {}", e))?;
        if let Some(db) = db_name {
            config.dbname(db);
        }
        // 显式 honoring URL 中的 sslmode=disable，避免 SSLRequest 阶段卡死
        if url.to_lowercase().contains("sslmode=disable") {
            config.ssl_mode(postgres::config::SslMode::Disable);
        }
        config.connect_timeout(PG_CONNECT_TIMEOUT);
        config.keepalives(true);
        config.keepalives_idle(PG_KEEPALIVE_IDLE);
        #[cfg(target_os = "linux")]
        {
            config.tcp_user_timeout(PG_TCP_USER_TIMEOUT);
        }
        Ok(config)
    }

    fn build_pg_tls() -> Result<MakeTlsConnector, String> {
        let connector = TlsConnector::builder()
            .build()
            .map_err(|e| format!("TLS connector 构建失败: {}", e))?;
        Ok(MakeTlsConnector::new(connector))
    }

    /// 为 (connection_id, db_name) 拿一条池，缓存命中则返回 clone，
    /// 否则按连接的 URL 构建新池（db_name 覆盖 URL 中的 dbname）。
    pub fn get_or_create_pg_pool(connection_id: &str, db_name: &str) -> Result<PgPool, String> {
        let conn_info = Self::get_connection(connection_id)?;
        let key = pg_key(connection_id, db_name);

        {
            let pools = Self::get_pg_pools_map().lock().unwrap();
            if let Some(pool) = pools.get(&key) {
                return Ok(pool.clone());
            }
        }

        let config = Self::build_pg_config(&conn_info.url, Some(db_name))?;
        let tls = Self::build_pg_tls()?;
        let manager = PostgresConnectionManager::new(config, tls);
        let pool = r2d2::Pool::builder()
            .max_size(PG_POOL_MAX_SIZE)
            .min_idle(Some(0))
            .connection_timeout(PG_CONNECT_TIMEOUT)
            .build_unchecked(manager);

        let mut pools = Self::get_pg_pools_map().lock().unwrap();
        pools.insert(key, pool.clone());
        Ok(pool)
    }

    /// 拿 PG 连接，附带"是否经历过一次自动重连"的标志。

    /// 直接用 postgres::Client::connect 一次，拿到真实错误（r2d2 会吞成 timeout）。
    fn pg_direct_connect_error(connection_id: &str, db_name: &str) -> Option<String> {
        let conn_info = Self::get_connection(connection_id).ok()?;
        let mut config = Self::build_pg_config(&conn_info.url, Some(db_name)).ok()?;
        if conn_info.url.to_lowercase().contains("sslmode=disable") {
            config.ssl_mode(postgres::config::SslMode::Disable);
        }
        let tls = Self::build_pg_tls().ok()?;
        match config.connect(tls) {
            Ok(_) => None,
            Err(e) => {
                if let Some(db) = e.as_db_error() {
                    let mut msg = format!("PG 直连失败: {} (SQLSTATE {}): {}", db.severity(), db.code().code(), db.message());
                    if let Some(d) = db.detail() { msg.push_str(&format!(" | detail: {}", d)); }
                    if let Some(h) = db.hint() { msg.push_str(&format!(" | hint: {}", h)); }
                    Some(msg)
                } else {
                    Some(format!("PG 直连失败: {}", e))
                }
            }
        }
    }



    pub fn acquire_pg_conn(
        connection_id: &str,
        db_name: &str,
    ) -> Result<ConnAcquired<PgConn>, String> {
        let mut last_error: Option<String> = None;

        for attempt in 0..2 {
            let pool = Self::get_or_create_pg_pool(connection_id, db_name)?;
            match pool.get_timeout(PG_POOL_GET_TIMEOUT) {
                Ok(mut conn) => match conn.simple_query("SELECT 1") {
                    Ok(_) => {
                        return Ok(ConnAcquired {
                            conn,
                            did_reconnect: attempt > 0,
                        });
                    }
                    Err(err) => {
                        last_error = Some(format!("PG 连接校验失败: {}", err));
                        Self::drop_pg_pool(connection_id, db_name);
                        if attempt == 0 {
                            continue;
                        }
                    }
                },
                Err(err) => {
                    let real_err = Self::pg_direct_connect_error(connection_id, db_name);
                    last_error = Some(real_err.unwrap_or_else(|| format!("获取 PG 连接失败: {}", err)));
                    Self::drop_pg_pool(connection_id, db_name);
                    if attempt == 0 {
                        continue;
                    }
                }
            }
        }

        Err(last_error.unwrap_or_else(|| "获取 PG 连接失败".to_string()))
    }

    pub fn delete_pool(connection_id: &str) {
        Self::drop_mysql_pool(connection_id);
        Self::drop_redis_client(connection_id);
        Self::drop_all_pg_pools_for(connection_id);
    }

    fn drop_mysql_pool(connection_id: &str) {
        let mut mysql_pools = Self::get_mysql_pools_map().lock().unwrap();
        mysql_pools.remove(connection_id);
    }

    fn drop_redis_client(connection_id: &str) {
        let mut redis_clients = Self::get_redis_clients_map().lock().unwrap();
        redis_clients.remove(connection_id);
    }

    fn drop_pg_pool(connection_id: &str, db_name: &str) {
        let mut pg_pools = Self::get_pg_pools_map().lock().unwrap();
        pg_pools.remove(&pg_key(connection_id, db_name));
    }

    pub fn drop_all_pg_pools_for(connection_id: &str) {
        let prefix = format!("{}|", connection_id);
        let mut pg_pools = Self::get_pg_pools_map().lock().unwrap();
        pg_pools.retain(|k, _| !k.starts_with(&prefix));
    }
    
    pub fn add_custom_redis_db(connection_id: &str, _db_name: String) -> Result<(), String> {
        let _client = Self::get_or_create_redis_client(connection_id)?;
        Ok(())
    }
}
