//! HTTP 请求（接口测试工具）：使用 libcurl 获取各阶段耗时，便于与浏览器/抓包工具对照。
use std::collections::HashMap;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use curl::easy::{Easy, List};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct HttpRequest {
    pub url: String,
    pub method: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub timeout: Option<u64>,
}

/// 与 libcurl CURLINFO_* 累计时间一致，前端展示为相邻阶段差值（见字段注释）。
#[derive(Debug, Serialize, Deserialize)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: HashMap<String, String>,
    pub body: String,
    /// 总耗时（与 curl TOTAL_TIME 一致）
    pub time_ms: u64,
    /// DNS 解析
    pub dns_ms: u64,
    /// TCP 建连（不含 DNS）
    pub tcp_ms: u64,
    /// TLS/SSL 握手（明文 HTTP 为 0）
    pub tls_ms: u64,
    /// 握手结束 → 即将开始传输：含上传请求体、协议协商等
    pub send_ms: u64,
    /// 等待首字节（TTFB）：请求已就绪后至收到响应第一个字节（服务端处理 + 网络）
    pub waiting_ms: u64,
    /// 首字节后下载正文
    pub download_ms: u64,
}

fn dur_ms(d: Duration) -> u64 {
    d.as_millis() as u64
}

fn sub_ms(a: Duration, b: Duration) -> u64 {
    dur_ms(a.saturating_sub(b))
}

fn time_or_zero(r: Result<Duration, curl::Error>) -> Duration {
    r.unwrap_or(Duration::ZERO)
}

/// 在阻塞线程中执行；由 `send_http_request` 经 `spawn_blocking` 调用。
fn send_http_request_inner(request: HttpRequest) -> Result<HttpResponse, String> {
    let mut easy = Easy::new();
    easy
        .url(&request.url)
        .map_err(|e| format!("URL 无效: {}", e))?;

    let timeout_ms = request.timeout.unwrap_or(30000);
    easy
        .timeout(Duration::from_millis(timeout_ms))
        .map_err(|e| format!("超时设置失败: {}", e))?;
    easy
        .connect_timeout(Duration::from_millis(timeout_ms.min(120_000)))
        .map_err(|e| format!("连接超时设置失败: {}", e))?;

    easy
        .follow_location(true)
        .map_err(|e| format!("重定向设置失败: {}", e))?;
    easy
        .max_redirections(10)
        .map_err(|e| format!("重定向次数设置失败: {}", e))?;

    // 与原先 reqwest `danger_accept_invalid_certs` 行为一致
    easy
        .ssl_verify_peer(false)
        .map_err(|e| format!("SSL 设置失败: {}", e))?;
    easy
        .ssl_verify_host(false)
        .map_err(|e| format!("SSL 主机校验设置失败: {}", e))?;

    let method = request.method.to_uppercase();
    let body_str = request.body.as_deref().unwrap_or("");
    let has_body =
        !body_str.is_empty() && !matches!(method.as_str(), "GET" | "HEAD" | "OPTIONS");

    match method.as_str() {
        "GET" => {}
        "HEAD" => {
            easy.custom_request("HEAD")
                .map_err(|e| format!("HEAD 设置失败: {}", e))?;
            easy.nobody(true)
                .map_err(|e| format!("HEAD 设置失败: {}", e))?;
        }
        "POST" => {
            easy.post(true).map_err(|e| format!("POST 设置失败: {}", e))?;
            if has_body {
                easy.post_fields_copy(body_str.as_bytes())
                    .map_err(|e| format!("请求体设置失败: {}", e))?;
            }
        }
        "PUT" | "PATCH" | "DELETE" => {
            easy.custom_request(&method)
                .map_err(|e| format!("{} 设置失败: {}", method, e))?;
            if has_body {
                easy.upload(true)
                    .map_err(|e| format!("上传设置失败: {}", e))?;
                let bytes = body_str.as_bytes().to_vec();
                let n = bytes.len() as u64;
                let mut cursor = std::io::Cursor::new(bytes);
                easy.post_field_size(n)
                    .map_err(|e| format!("请求体长度失败: {}", e))?;
                easy.read_function(move |into_buf| Ok(cursor.read(into_buf).unwrap_or(0)))
                    .map_err(|e| format!("读请求体失败: {}", e))?;
            }
        }
        "OPTIONS" => {
            easy.custom_request("OPTIONS")
                .map_err(|e| format!("OPTIONS 设置失败: {}", e))?;
            if has_body {
                easy.upload(true)
                    .map_err(|e| format!("上传设置失败: {}", e))?;
                let bytes = body_str.as_bytes().to_vec();
                let n = bytes.len() as u64;
                let mut cursor = std::io::Cursor::new(bytes);
                easy.post_field_size(n)
                    .map_err(|e| format!("请求体长度失败: {}", e))?;
                easy.read_function(move |into_buf| Ok(cursor.read(into_buf).unwrap_or(0)))
                    .map_err(|e| format!("读请求体失败: {}", e))?;
            }
        }
        _ => return Err(format!("不支持的 HTTP 方法: {}", request.method)),
    }

    // 跟随重定向时 libcurl 会多次回调；只保留最后一次响应的头，避免与中间 302 混在一起
    let header_blob = Arc::new(Mutex::new(Vec::<u8>::new()));
    let hb = Arc::clone(&header_blob);
    easy.header_function(move |h| {
        let chunk = String::from_utf8_lossy(h);
        let mut blob = hb.lock().unwrap();
        if chunk.trim_start().starts_with("HTTP/") {
            blob.clear();
        }
        blob.extend_from_slice(h);
        true
    })
    .map_err(|e| format!("响应头回调失败: {}", e))?;

    let body_out = Arc::new(Mutex::new(Vec::<u8>::new()));
    let bo = Arc::clone(&body_out);
    easy.write_function(move |data| {
        bo.lock().unwrap().extend_from_slice(data);
        Ok(data.len())
    })
    .map_err(|e| format!("响应体回调失败: {}", e))?;

    let mut req_headers = List::new();
    for (k, v) in &request.headers {
        let line = format!("{}: {}", k, v);
        req_headers
            .append(&line)
            .map_err(|e| format!("请求头格式错误: {}", e))?;
    }
    easy.http_headers(req_headers)
        .map_err(|e| format!("请求头设置失败: {}", e))?;

    easy.perform().map_err(|e| format!("请求失败: {}", e))?;

    let status_code = easy
        .response_code()
        .map_err(|e| format!("读取状态码失败: {}", e))? as u16;

    let t_n = time_or_zero(easy.namelookup_time());
    let t_c = time_or_zero(easy.connect_time());
    let t_a = time_or_zero(easy.appconnect_time());
    let t_pre = time_or_zero(easy.pretransfer_time());
    let t_start = time_or_zero(easy.starttransfer_time());
    let t_total = time_or_zero(easy.total_time());

    let dns_ms = dur_ms(t_n);
    let tcp_ms = sub_ms(t_c, t_n);
    let tls_ms = sub_ms(t_a, t_c);
    let send_ms = sub_ms(t_pre, t_a);
    let waiting_ms = sub_ms(t_start, t_pre);
    let download_ms = sub_ms(t_total, t_start);
    let time_ms = dur_ms(t_total);

    let header_bytes = header_blob.lock().unwrap().clone();
    let body_vec = body_out.lock().unwrap().clone();

    let (status_text, resp_headers) = parse_response_headers(&header_bytes, status_code);

    let body = String::from_utf8_lossy(&body_vec).into_owned();

    Ok(HttpResponse {
        status: status_code,
        status_text,
        headers: resp_headers,
        body,
        time_ms,
        dns_ms,
        tcp_ms,
        tls_ms,
        send_ms,
        waiting_ms,
        download_ms,
    })
}

fn parse_response_headers(raw: &[u8], fallback_status: u16) -> (String, HashMap<String, String>) {
    let text = String::from_utf8_lossy(raw);
    let mut status_text = String::new();
    let mut headers = HashMap::new();

    for line in text.split(|c| c == '\n' || c == '\r') {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("HTTP/") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 3 {
                status_text = parts[2..].join(" ");
            }
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_string(), v.trim().to_string());
        }
    }

    if status_text.is_empty() {
        status_text = canonical_reason(fallback_status).to_string();
    }

    (status_text, headers)
}

fn canonical_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "",
    }
}

#[tauri::command]
pub async fn send_http_request(request: HttpRequest) -> Result<HttpResponse, String> {
    tokio::task::spawn_blocking(move || send_http_request_inner(request))
        .await
        .map_err(|e| format!("HTTP 任务异常: {}", e))?
}
