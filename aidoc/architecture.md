# aigo 架构与 Agent / Skill / MCP 运行模式

本文记录当前 aigo 的软件架构，以及 Chat 本地智能体、Skill、MCP 的管理和运行方式。

## 总体架构

aigo 是一个 Tauri 2 桌面应用：前端是静态 HTML/CSS/JS，系统能力统一通过 Rust/Tauri commands 暴露。没有 Python/Node 常驻后端；即使 MCP server 需要 `node`/`python` 启动，也只是按用户配置临时作为 stdio 子进程运行。

```text
src/*.html + src/js/*
  └─ Tauri invoke / Channel
      └─ src-tauri/src/commands/*
          ├─ ai.rs / ai_metrics.rs
          ├─ commands/agent.rs
          ├─ commands/database.rs + database/*
          ├─ commands/config.rs / chat_store.rs / history.rs
          └─ utils/*
```

核心原则：

- 前端只负责 UI、流式展示、审批卡片和设置页交互。
- Rust 后端负责所有真实动作：AI HTTP 调用、文件读写、命令执行、MCP stdio 调用、数据库访问。
- 本地动作统一经过 `commands/agent.rs` 的权限评估、信任规则和高风险拦截。
- 用户数据统一落在数据目录，可在设置页迁移。

## 前端结构

主要页面：

- `src/index.html`：主壳，底部导航和 iframe 页面切换。
- `src/chat.html` + `src/js/chat.js`：AI Chat、会话、流式输出、Agent 工具卡片。
- `src/db.html` + `src/js/db.js`：数据库连接、表浏览、SQL 编辑器、连接探活状态。
- `src/settings.html` + `src/js/settings/*.js`：主题、数据目录、AI 模型、智能体权限、DevTools。
- `src/js/tools/*.js`：开发者小工具集合。

前端没有构建链。JS 是浏览器原生脚本，调用后端走 `window.__TAURI__.core.invoke`；流式 AI 走 Tauri `Channel`。

## 主题与启动防闪烁

主题用 `data-theme`（`light` | `dark`）驱动，深色变量定义在 `src/shared.css` 的通用选择器 `[data-theme="dark"]` 上，挂到 `<html>` 或 `<body>` 都能级联生效。运行时切换由「设置页 → 父窗口 → 各 iframe」的 postMessage 同步（见 `theme-manager.js` 的 `initIframePage`）。

启动时若等 JS 跑完再上色，暗色下会先白屏再切换。防闪烁分三层，缺一不可：

1. **每个页面 `<body>` 开头内联预置脚本**：首帧前同步把 `data-theme` 写到 `documentElement` 和 `body`。必须内联、必须在渲染前；外链脚本或 `DOMContentLoaded` 都太晚。
2. **父窗口经 iframe URL 下发主题**：`index.html` 的 iframe 用 `data-src` 占位，`loadIframes()` 在确定主题后把 `src` 拼成 `xxx.html?theme=dark` 再加载；iframe 预置脚本**优先读 `location.search` 的 `?theme=`**。这是唯一可靠的同步通道（原因见下）。
3. **iframe 隐藏到加载完成再淡入**：`.page iframe` 初始 `opacity:0`，`onload`（此时已 themed）后加 `.loaded` 淡入；背后垫 `.content` 深色背板（外加 `html`、`.page iframe` 的主题底色兜底），并有 1.5s 兜底强制显示，避免内容永久隐藏。

### 踩过的坑（别再走一遍）

- **iframe 的 `localStorage` 在 WebKitGTK 里与顶层隔离**：子页 `localStorage.getItem('theme')` 取到 null → 回退浅色 → 白。不能让 iframe 自己读 localStorage 定主题。
- **跨框架 DOM 访问也读不到**：`window.parent.document…` 在这套 WebView 下被挡。→ 最终用 iframe 自己的 URL（`?theme=`）传主题，URL 是 100% 同步可读的。
- **真正的白底是 WebKit 给 iframe 合成层刷的**：在子文档画第一帧之前，iframe 的 compositing layer 是白的；这层在文档 CSS/JS 生效之前出现，**在 iframe 内部怎么改都够不着**（顶层外壳不是 iframe，所以它不白）。只能在父窗口把 iframe 藏起来、垫深色背板、加载完再淡入。
- 一句话结论：**iframe 的启动主题 / 白闪，修在父窗口，别修在 iframe 文档内部。**

## Rust 后端结构

入口：

- `src-tauri/src/lib.rs`：初始化配置、AI 模块，注册所有 Tauri commands。

主要模块：

- `src-tauri/src/ai.rs`：OpenAI-compatible LLM 调用层，主备链、健康度、流式 SSE 解析。
- `src-tauri/src/ai_metrics.rs`：LLM 调用指标聚合与 JSONL 落盘。
- `src-tauri/src/commands/ai.rs`：Chat 页面用的 `ai_chat_messages`（非流式回退）与模型管理命令；流式与工具循环在 `commands/agent.rs`。
- `src-tauri/src/commands/agent.rs`：本地 Agent、工具执行、Skill 扫描、MCP 调用、权限设置。
- `src-tauri/src/commands/database.rs`：数据库查询、SQL 执行、AI 生成 SQL。
- `src-tauri/src/database/*`：MySQL/PostgreSQL/Redis 连接池、自动重连和探活。
- `src-tauri/src/probe_scheduler.rs`：数据库后台探活调度。
- `src-tauri/src/commands/config.rs`：数据目录和配置 JSON 文件。
- `src-tauri/src/commands/chat_store.rs`：Chat 会话落盘。

## AI 调用层

LLM 配置保存在 `llm_profiles.json`，由 `ai.rs` 读取。调用流程：

1. 构造 OpenAI-compatible `/chat/completions` 请求。
2. 按主模型、备用模型、降级模型组成调用链。
3. 失败会记录健康度，连续失败进入临时冷却。
4. 流式调用解析 SSE `data:` 行，向前端发送 `start`、`delta`、`reasoning`。
5. 指标写入 `ai_metrics.rs`。

当前后端会打印真实 AI 请求与返回内容：

- 请求日志包含 `stream`、`profile`、`model`、`base_url`、实际 `messages`。
- 返回日志包含 `stream`、`profile`、最终 `content`。
- 不打印 API key 或 Authorization header。

## Chat Agent 工作模式

Agent 不是让模型直接控制电脑，而是“工具请求 + 用户审批 + 后端执行 + 结果回喂”的受控循环。

```text
用户消息
  -> chat.js 构造上下文
  -> agent_run_turn
  -> LLM 输出普通回复或 aigo_tool_call JSON
  -> 后端解析工具请求并评估权限
  -> 前端显示工具审批卡片
  -> agent_execute_tool 在 Rust 后端执行
  -> 工具结果作为新 user message 回喂模型
  -> 最多循环 6 轮
```

模型请求工具时必须输出结构化 JSON：

```json
{
  "aigo_tool_call": {
    "tool": "read_file",
    "args": { "path": "/absolute/path" },
    "reason": "需要读取文件了解上下文"
  }
}
```

目前内置工具：

| 工具 | 作用 | 默认风险 |
|---|---|---|
| `list_dir` | 列出可信目录内目录项 | 低 |
| `read_file` | 读取可信目录内文本文件，大小截断 | 低 |
| `write_file` | 写入可信目录内文件 | 高 |
| `run_command` | 执行单个命令（默认 cwd 为用户家目录），带超时和输出截断 | 高 |
| `mcp_call` | 调用已配置 MCP server 的工具 | 高 |

安全限制：

- 文件读写路径必须位于可信目录或应用数据目录内；`run_command` 的 cwd 不受可信目录拦截。
- `run_command` 未指定 cwd，或 cwd 为 `/`、`/tmp` 等中性路径时，落到用户家目录；显式给出存在的目录则直接使用。
- `run_command` 不支持 shell 管道、重定向、多命令；命令行会拆成单个程序和参数。
- 命令执行有超时，stdout/stderr 有输出上限。
- 命令环境变量最小化，只保留基础 `PATH`、`HOME`、`LANG`。
- `rm -rf`、`sudo`、`su`、`mkfs`、`dd`、`shutdown`、`reboot`、`kill -9`、`pkill` 等高风险命令会被后端拦截。

## 审批与信任规则

设置页“智能体权限”管理以下配置，落盘到 `agent_settings.json`：

- `approval_mode`：默认审批策略，三种行为彼此区分（永久信任在任意模式下都跳过确认，但不跳过安全检查）：
  - `always_confirm`：读取与写文件/命令/MCP 都需确认，且不启用“本次信任”自动放行。
  - `read_auto_write_confirm`：读取自动；写文件/命令/MCP 每次都需确认（不记会话信任）。
  - `session_trust_first`：读取自动；写文件/命令/MCP 首次需确认，可用“本次信任”在本会话内自动放行同一目标。
- `trusted_dirs`：可信目录。约束 `list_dir` / `read_file` / `write_file` 的路径；不拦截 `run_command` 的 cwd。
- `permanent_trusts`：永久信任规则。来自工具卡片的“永久信任”，可在设置页移除。
- `skill_dirs`：Skill 扫描目录。
- `mcp_servers`：MCP server 配置。

前端卡片按当前模式提供操作：

- 执行一次
- 本次信任（仅 `session_trust_first` 模式出现，本会话内自动放行同一目标）
- 永久信任
- 拒绝

会话信任只存在于前端内存，重启即失效。永久信任只跳过同一工具/目标的确认，不会跳过后端安全检查和高风险拦截。

## Skill 管理与运行模式

Skill 采用本地目录扫描模式。设置页可添加目录，后端递归寻找 `SKILL.md`，默认会尝试扫描：

- `~/.cursor/skills`
- `~/.cursor/skills-cursor`

运行时：

1. `agent_run_turn` 取最近一条真正的用户问题（跳过工具结果回喂消息）。
2. 后端扫描已配置 Skill。
3. 用 Skill 名称和描述与问题做轻量 token 匹配（ASCII 词 + CJK 相邻二元组）。
4. 最多取 3 个匹配 Skill。
5. 将 `SKILL.md` 内容截断后注入系统提示词。
6. 模型按 Skill 中的流程和约束工作。

当前 Skill 不会自动执行脚本。若 Skill 指示需要执行动作，仍必须通过 `read_file`、`write_file`、`run_command`、`mcp_call` 等工具请求，并走统一审批。

## MCP 管理与运行模式

当前 MCP 支持 stdio server。设置页可配置：

- `id`：server 标识，供 `mcp_call.server_id` 使用。
- `name`：显示名称。
- `command`：可执行程序，如 `npx`、`node`、`python`。
- `args`：JSON 数组形式的参数。
- `cwd`：可选工作目录。
- `enabled`：是否启用。

列工具：

1. 设置页点击 `tools`。
2. 后端临时启动 MCP server 子进程。
3. 发送 JSON-RPC `initialize`。
4. 发送 `notifications/initialized`。
5. 发送 `tools/list`。
6. 读取 id=2 的响应，展示工具名和描述。
7. 结束子进程。

调用工具：

1. 模型请求：

```json
{
  "aigo_tool_call": {
    "tool": "mcp_call",
    "args": {
      "server_id": "filesystem",
      "tool_name": "read_file",
      "arguments": { "path": "/tmp/a.txt" }
    },
    "reason": "需要通过 MCP server 读取文件"
  }
}
```

2. 后端按 `mcp_call` 做权限评估。
3. 前端展示审批卡片。
4. 用户批准后，后端启动 MCP server，发送 `initialize`、`notifications/initialized`、`tools/call`。
5. 结果回喂模型。

MCP 调用有 30 秒超时。MCP server 本身由用户配置，aigo 不会内置任意外部服务权限。

## 数据目录文件

常见文件：

| 文件 | 内容 |
|---|---|
| `llm_profiles.json` | AI 模型 profile、主模型、备用链 |
| `llm_metrics.jsonl` | AI 调用指标 |
| `chat_sessions.json` | Chat 会话历史 |
| `agent_settings.json` | Agent 审批策略、可信目录、Skill 目录、MCP server、永久信任 |
| `db_connections.json` | 数据库连接配置 |
| `api_test_data.json` | API 测试工具数据 |
| `sql_snippets.json` | SQL / Redis 片段 |
| `fields_*.json` | 数据表字段说明 |

## 添加新本地工具

1. 在 `src-tauri/src/commands/agent.rs` 定义参数、摘要、信任 key。
2. 在 `assess_request` 中加入权限评估。
3. 在 `execute_tool_checked` 中分发到执行函数。
4. 在 `agent_tool_prompt` 里描述工具 JSON 协议。
5. 在 `src/js/chat.js` 中补工具名称和摘要显示。
6. 加单元测试覆盖解析和高风险策略。

## 已知边界

- 当前 MCP 只支持 stdio 模式，不支持 SSE/HTTP MCP transport。
- Skill 匹配是轻量 token 匹配（ASCII 词 + CJK 二元组），不是向量检索。
- MCP tools 刷新会临时启动 server；如果 server 初始化很慢或需要交互登录，会超时或失败。
- `run_command` 为安全起见不走 shell，不支持管道和重定向。
- Agent 工具循环上限为 6 轮。
- Linux 下若桌面图标主题缺少 `image-missing.svg`，原生文件/目录对话框可能在取消时触发 GTK abort；启动时会尝试修补或回退到 Adwaita（见 `lib.rs` 的 `ensure_safe_gtk_icon_theme`）。
