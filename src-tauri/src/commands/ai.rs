// Copyright (c) 2026 IanVzs. All rights reserved.

use crate::ai::{self, ChatMessage, LLMProfile};
use crate::ai_metrics;
use serde::Serialize;
use tauri::command;

#[derive(Debug, Clone, Serialize)]
pub struct MaskedProfile {
    pub id: String,
    pub name: String,
    pub model: String,
    pub base_url: String,
    pub api_key_masked: String,
    pub temperature: f32,
    pub top_p: f32,
    pub max_tokens: Option<u32>,
    pub timeout_secs: u64,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LLMState {
    pub primary_id: Option<String>,
    pub backup_ids: Vec<String>,
    pub profiles: Vec<MaskedProfile>,
}

#[command]
pub fn get_llm_profiles() -> Result<LLMState, String> {
    let cfg = ai::get_config();
    let profiles = cfg
        .profiles
        .into_iter()
        .map(|p| MaskedProfile {
            api_key_masked: ai::mask_api_key(&p.api_key),
            id: p.id,
            name: p.name,
            model: p.model,
            base_url: p.base_url,
            temperature: p.temperature,
            top_p: p.top_p,
            max_tokens: p.max_tokens,
            timeout_secs: p.timeout_secs,
            note: p.note,
        })
        .collect();
    Ok(LLMState {
        primary_id: cfg.primary_id,
        backup_ids: cfg.backup_ids,
        profiles,
    })
}

#[command]
pub fn add_llm_profile(profile: LLMProfile) -> Result<(), String> {
    ai::add_or_update_profile(profile).map_err(|e| e.to_string())
}

/// 更新 profile：api_key 为空时保留旧值，避免误清空敏感字段。
#[command]
pub fn update_llm_profile(id: String, mut profile: LLMProfile) -> Result<(), String> {
    if profile.api_key.is_empty() {
        let cfg = ai::get_config();
        if let Some(old) = cfg.profiles.iter().find(|p| p.id == id) {
            profile.api_key = old.api_key.clone();
        }
    }
    profile.id = id;
    ai::add_or_update_profile(profile).map_err(|e| e.to_string())
}

#[command]
pub fn remove_llm_profile(id: String) -> Result<(), String> {
    ai::remove_profile(&id).map_err(|e| e.to_string())
}

#[command]
pub fn set_llm_primary(id: Option<String>) -> Result<(), String> {
    ai::set_primary(id.as_deref()).map_err(|e| e.to_string())
}

#[command]
pub fn set_llm_backups(ids: Vec<String>) -> Result<(), String> {
    ai::set_backups(ids).map_err(|e| e.to_string())
}

#[command]
pub fn reload_llm_config() -> Result<(), String> {
    ai::load_config().map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct TestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub reply: Option<String>,
    pub error: Option<String>,
}

#[command]
pub async fn test_llm_profile(id: String) -> Result<TestResult, String> {
    let result =
        tokio::task::spawn_blocking(move || ai::test_profile(&id))
            .await
            .map_err(|e| e.to_string())?;
    match result {
        Ok((latency_ms, reply)) => Ok(TestResult {
            ok: true,
            latency_ms,
            reply: Some(reply),
            error: None,
        }),
        Err(e) => Ok(TestResult {
            ok: false,
            latency_ms: 0,
            reply: None,
            error: Some(e.to_string()),
        }),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LLMMetricsPayload {
    pub items: Vec<MetricItem>,
    pub totals: ai_metrics::Totals,
}

#[derive(Debug, Clone, Serialize)]
pub struct MetricItem {
    pub id: String,
    pub stats: ai_metrics::ProfileStats,
    pub avg_duration_ms: u64,
    pub health: ai::HealthInfo,
}

#[command]
pub fn get_llm_metrics() -> Result<LLMMetricsPayload, String> {
    let snap = ai_metrics::snapshot();
    let items = snap
        .items
        .into_iter()
        .map(|it| MetricItem {
            health: ai::health_info_for(&it.id),
            id: it.id,
            stats: it.stats,
            avg_duration_ms: it.avg_duration_ms,
        })
        .collect();
    Ok(LLMMetricsPayload {
        items,
        totals: snap.totals,
    })
}

#[command]
pub fn get_llm_recent_records(limit: Option<usize>) -> Result<Vec<ai_metrics::Record>, String> {
    Ok(ai_metrics::recent(limit.unwrap_or(50)))
}

#[command]
pub fn reset_llm_metrics() -> Result<(), String> {
    ai_metrics::reset();
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatReply {
    pub reply: String,
    pub profile_id: String,
}

/// 给 chat 页面用的通用对话接口（非流式）。
/// 失败自动按主备链回退；调用计入指标。
#[command]
pub async fn ai_chat(
    prompt: String,
    system: Option<String>,
) -> Result<ChatReply, String> {
    tokio::task::spawn_blocking(move || {
        let result = ai::chat_with_system(&prompt, system.as_deref());
        result.map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
    .map(|(reply, profile_id)| ChatReply { reply, profile_id })
}

/// 多轮对话接口：前端传入完整的历史消息（role: user/assistant），
/// 可选 system 提示会被前置，可选 profile 指定优先使用的模型（其余作为自动回退）。
/// 失败自动按主备链回退；调用计入指标。
#[command]
pub async fn ai_chat_messages(
    messages: Vec<ChatMessage>,
    system: Option<String>,
    profile: Option<String>,
) -> Result<ChatReply, String> {
    tokio::task::spawn_blocking(move || {
        let mut msgs: Vec<ChatMessage> = Vec::with_capacity(messages.len() + 1);
        if let Some(sys) = system.as_deref() {
            if !sys.trim().is_empty() {
                msgs.push(ChatMessage {
                    role: "system".to_string(),
                    content: sys.to_string(),
                });
            }
        }
        msgs.extend(messages);
        ai::chat_preferred(&msgs, profile.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
    .map(|(reply, profile_id)| ChatReply { reply, profile_id })
}

// 历史的 ai_chat_stream / stop_ai_stream 流式命令已下线：Chat 现在统一走
// commands::agent::agent_run_turn（含工具循环），其取消由 agent_stop_stream 负责。
// 非 Channel 环境下回退到非流式的 ai_chat_messages。
