# Tauri Rust 后端代码结构说明

更完整的当前软件架构、Chat Agent、Skill、MCP 运行模式见
[`../../aidoc/architecture.md`](../../aidoc/architecture.md)。

## 当前目录结构

```text
src-tauri/src/
├── lib.rs                  # Tauri 入口，初始化配置/AI，注册 commands
├── ai.rs                   # OpenAI-compatible LLM 调用、主备链、健康度、流式解析
├── ai_metrics.rs           # AI 调用指标聚合与 JSONL 落盘
├── probe_scheduler.rs      # 数据库后台探活调度器
├── commands/               # Tauri commands，前端 invoke 的主要边界
│   ├── ai.rs               # Chat（非流式回退）/ 模型管理命令
│   ├── agent.rs            # 本地 Agent、流式对话与工具循环、权限、Skill、MCP
│   ├── chat_store.rs       # Chat 会话持久化
│   ├── config.rs           # 数据目录与配置文件
│   ├── connection.rs       # 数据库连接管理
│   ├── database.rs         # 数据库查询、SQL 执行、AI 生成 SQL
│   ├── history.rs          # 历史/字段配置
│   ├── http_send.rs        # API 测试工具 HTTP 发送
│   ├── probe.rs            # 数据库即时探活命令
│   └── sql_store.rs        # SQL/Redis 片段存储
├── database/               # 数据库连接池、模型、探活实现
│   ├── manager.rs
│   ├── models.rs
│   ├── probe.rs
│   └── redis_namespaces.rs
└── utils/                  # 前端日志、窗口操作等杂项工具
```

## 模块边界

- 前端不能直接执行系统动作，只能通过 Tauri commands。
- `commands/agent.rs` 是本地动作统一入口：读写文件、命令执行、MCP 调用都在这里做权限评估。
- 数据库访问集中在 `commands/database.rs` 与 `database/*`，连接池由 `ConnectionManager` 管理。
- AI HTTP 调用集中在 `ai.rs`，命令层只负责把前端参数转成 `ChatMessage` 和流式事件。

## 添加新的 Tauri command

1. 在 `commands/` 下创建新文件或添加到现有文件。
2. 使用 `#[tauri::command]` 标记函数。
3. 在 `commands/mod.rs` 中导出模块。
4. 在 `lib.rs` 的 `invoke_handler` 中注册。
5. 涉及阻塞 I/O 时使用 `tokio::task::spawn_blocking`（或 `tauri::async_runtime::spawn_blocking`）。数据库 command 的惯例是：把原函数改名为 `xxx_inner`（同步），`#[tauri::command]` 只保留 async 壳子，在壳子里 `spawn_blocking` 调 `xxx_inner`。`postgres` crate 内部会自己 `block_on`，在 tokio worker 线程上直接调会 panic（`Cannot start a runtime from within a runtime`）。

## 添加新的 Agent 工具

1. 在 `commands/agent.rs` 定义工具参数和执行函数。
2. 在 `assess_request` 中加入权限评估。
3. 在 `execute_tool_checked` 中分发执行。
4. 在 `agent_tool_prompt` 中补工具 JSON 协议。
5. 在 `src/js/chat.js` 中补工具卡片展示文案。
6. 补单元测试并运行 `cargo test commands::agent::tests`。
