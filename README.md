<div align="center">

# aigo

**把开发者日常 80% 的高频小工具，打成一个 ~10 MB 的桌面应用。**

[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-stable-CE412B?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey)](#-下载与安装)
[![License](https://img.shields.io/badge/license-TBD-blue)](#-许可证)

聊 AI + 本地 Agent · 管 MySQL/PostgreSQL/Redis · 写 SQL · 一堆开发者小工具  
**原生 Rust 内核 · 零外部后端依赖 · 离线可用 · 启动 ~1 秒**

</div>

---

## 项目定位

aigo 不是又一个 Electron 套壳的工具站。

它用 **Tauri 2** 跑系统 WebView 渲染前端，**所有重活全部由 Rust 处理**——数据库连接池、HTTP 请求、AI 调用、连接探活、Agent 工具执行与权限审批、文件管理……前端只负责画 UI。

最终产物：

- **Linux 上 `.rpm` / `.deb` 大约 10 MB**（同等功能的 Electron 应用通常 200 MB+）
- 启动到可交互**约 1 秒**
- 完全离线可用，**不依赖任何 Python / Node 后台进程**
- 一切配置文件存在你自己指定的目录里，**支持一键迁移**

---

## 亮点速览

<table>
<tr>
<td width="50%" valign="top">

### AI 助手 · 真正能用的那种

不只是塞个 ChatGPT 入口。aigo 内置完整的 **LLM 调用层**：

- **OpenAI 兼容协议**，可对接 DeepSeek / 火山 / Kimi / OpenAI / Claude 兼容网关
- **流式输出 + 一键停止**：回答逐字吐出，生成中发送键变「停止」，中断后保留已生成内容
- **思考模式**：支持的模型（如 `deepseek-reasoner`）单独展示推理过程，可折叠
- **多轮对话 + 会话历史**：完整上下文，左侧列表切换 / 重载 / 新建；自动持久化，支持搜索、置顶、重命名、归档、删除、清空
- **逐对话选模型**：单独锁定一个已配置模型或交给主备链自动选择，回答上标注实际使用的模型
- **系统提示词 / 角色设定**：每个对话单独配置，约束 AI 身份与风格
- **消息级操作**：重新生成 / 失败重试 / 编辑并重发 / 复制 / 删除 / 整段导出 Markdown
- **多模型主备链 + 健康度感知**：主挂自动切备用 #1 → #2 → ……，连续失败的模型自动冷却降级
- **用量统计 / 连通性测试 / API Key 自动脱敏**

</td>
<td width="50%" valign="top">

### 本地 Agent · 受控的工具循环

让 AI 真正动手，但每一步都攥在你手里：

- **五种内置工具**：列目录 · 读文件 · 写文件 · 执行命令 · 调用 MCP
- **受控循环**：模型请求工具 → 审批卡片 → Rust 后端执行 → 结果回喂模型，最多 6 轮
- **三档审批策略**：每次确认 / 读自动写确认 / 会话信任优先
- **信任分层**：执行一次 · 本次信任 · 永久信任 · 拒绝（永久信任可在设置撤销）
- **可信目录沙箱**：文件读写必须落在可信目录内；命令 cwd 默认家目录，不因 `/`、`/tmp` 被拒
- **高风险拦截**：`rm -rf` / `sudo` / `mkfs` 等后端直接挡下；命令不走 shell、带超时与输出上限
- **Skill 自动注入**：扫描本地 `SKILL.md`，按问题匹配相关流程注入提示词
- **MCP（stdio）**：配置 server 后，AI 经 `mcp_call` 调用，同样走审批

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 数据库管理 · MySQL / PostgreSQL / Redis

不是简单的命令行包装，是带 GUI 的客户端：

- **三库统一连接管理**，独立的连接池 + 自动重连
- **后台探活调度器**周期 ping，前端实时显示在线/离线状态
- **侧栏三态切换**：连接树 · 表搜索 · SQL 文件
- **SQL 文件管理**：把常用 SQL / Redis 片段按分类存起来，随取随用
- **CodeMirror SQL 编辑器** + 历史记录 + 收藏置顶
- **GUI 查询构建器**——chip 风格的字段/WHERE/ORDER/LIMIT，不会写 SQL 也能查
- **AI 自然语言生成 SQL**：把当前表结构喂给模型，回车直出
- **数据浏览**：分页、字段说明配置、详情编辑（带主键检测）

</td>
<td width="50%" valign="top">

### 工具集 · 17 个高频小工具

```
编解码     URL · JSON · MD5
时间日期   时间戳 ⇄ 各种格式
标识符     UUID · 二维码（生成+扫描）
            短链接 · 路径参数解析
测试数据   身份证 · 中文姓名 · 密码生成
            头像生成器
网络调试   API 测试 · HTTP Header
            域名解析 · IP 查询
图像处理   图像压缩
```

每个工具是独立的 `src/js/tools/*.js`，  
注册到 `tools-registry.js` 即可——**自己加新工具几行代码就行**。

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### 体验细节

- **浅色 / 深色主题**，可跟随系统；**启动前同步套用主题**，暗色下不再先白屏再变黑
- **自绘 24 px 极简标题栏**，跨平台统一观感
- **UI 字体 / 等宽字体可分别配置**，自动探测系统已装字体
- **配置存储目录可迁移**——切换目录时所有数据（SQL 历史 / 文件、字段配置、数据库连接、AI 模型、Chat/Agent 配置与指标日志）一键搬家
- **DevTools 默认关闭**，需要时在设置里开启
- **跨平台**：Linux / macOS / Windows 三端通用代码路径

</td>
</tr>
</table>

---

## 截图

<div align="center">
<img src="screenshot/db-browser.png" alt="aigo 数据库浏览界面" width="100%" />
<sub>数据库浏览：左侧连接树 · 多 Tab · AI 自然语言生成 SQL · 表格数据（图中为示例 mock 数据）</sub>
</div>

---

## 下载与安装

### 从源码运行 / 打包

#### 1. 装系统依赖

参考 [Tauri 2 前置](https://v2.tauri.app/start/prerequisites/)，下面是抄作业版：

<details>
<summary><b>Linux</b></summary>

**Fedora / RHEL**

```bash
sudo dnf install webkit2gtk4.1-devel openssl-devel gtk3-devel \
  libappindicator-gtk3-devel librsvg2-devel gcc gcc-c++ curl wget file
```

**Debian / Ubuntu**

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libssl-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev
```

**Arch**

```bash
sudo pacman -S webkit2gtk-4.1 gtk3 libappindicator-gtk3 librsvg base-devel \
  curl wget file openssl
```

</details>

<details>
<summary><b>macOS</b></summary>

```bash
xcode-select --install
```

</details>

<details>
<summary><b>Windows</b></summary>

装 [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 并选择 "C++ 桌面开发" 工作负载。WebView2 一般系统自带；老系统去微软网站补一个。

</details>

#### 2. 装 Node.js（用任意主流版本管理器装 18+ 都行）

#### 3. 装 Rust（stable）

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

#### 4. 跑起来

```bash
git clone <你的仓库地址>
cd aigo
make init     # 一键补齐工具链与依赖（Windows 走 winget/Chocolatey）
make run      # 首次启动会自动复制配置模板 + 生成图标
```

> `make init` 会检测并安装缺失的 Node.js 18+、Rust stable、Visual Studio C++ Build Tools（Windows）、WebView2、NSIS，然后跑 `npm install`；已安装的工具会自动跳过。Windows 还需先装好 GNU make（如 `choco install make -y`）。

---

### 打 release 安装包

```bash
make build
```

产物在 `src-tauri/target/release/bundle/`，**默认在 Linux 上吐 `.deb` 和 `.rpm`**。

想要其它格式，去 `src-tauri/tauri.conf.json.template` 改 `bundle.targets`，可选：

| 平台 | 可选 target |
|------|-------------|
| Linux | `deb`, `rpm`, `appimage` |
| Windows | `msi`, `nsis` |
| macOS | `app`, `dmg` |

> **注意**：macOS / Windows 安装包只能在对应系统上编。aigo 当前未提供 CI 自动构建，要打跨平台得在对应机器或 CI 上跑。

Windows 上默认打 NSIS 包；改打 MSI：`make build WIN_BUNDLE_TARGET=msi`（需 WiX Toolset 3，`make init` 指定该目标时会自动安装）。本地生成的 `tauri.conf.json` 会按当前平台自动修正 `bundle.targets`。

---

### 一键装到本机

```bash
make install   # Windows: 静默安装 MSI/NSIS；Linux: dnf/apt 安装 RPM/DEB；macOS: 打开 DMG
```

---

## 快速上手

### 配置 AI

aigo 的 AI 能力（聊天、SQL 生成）都需要先配模型：

1. 启动应用 → 点底部「设置」
2. 找到 **AI 模型** 卡片 → 点「+ 新增模型」
3. 填写：
   - **名称**：自取（如 `DeepSeek V3`）
   - **模型 ID**：服务方约定的模型名（如 `deepseek-chat`）
   - **Base URL**：API 端点（如 `https://api.deepseek.com/v1`）
   - **API Key**：你自己的 key
4. 创建后点「设为主模型」
5. （可选）再加一个备用模型 → 勾「加入备用」，构建主备链

### 连接数据库

1. 点底部「数据库」 → 上方「+」按钮
2. 选数据库类型（MySQL / PostgreSQL / Redis）
3. 填写连接 URL：
   - MySQL：`mysql://user:pass@host:3306/dbname`
   - PostgreSQL：`postgres://user:pass@host:5432/dbname`
   - Redis：`redis://host:6379`
4. 保存后双击连接 → 选 database → 选表，开始浏览

### 用 AI 写 SQL

1. 打开任意一张表
2. 在 SQL 编辑器**上方**的 AI 自然语言输入框里写需求  
   （例：「按 created_at 倒序取最近 10 条」）
3. 按 **Enter**，AI 会结合当前表名 + 字段 + 类型 + 约束生成 SQL，自动填入编辑器
4. 检查无误后点「执行」

### 使用 Chat 本地 Agent

1. 配好 AI 模型后打开「聊天」
2. 直接提出需要本地上下文或动作的任务，例如「读一下这个文件并总结」「跑一下 cargo check」
3. AI 若需要本地动作，会发起工具请求；界面会显示审批卡片
4. 卡片按当前审批策略给出「执行一次 / 本次信任 / 永久信任 / 拒绝」（「本次信任」仅在“会话信任优先”策略下出现）
5. 工具结果会回喂给模型，模型继续回答

### 配置 Skill / MCP

1. 打开「设置」→「智能体权限」
2. **Skills**：点「管理 Skill」打开弹窗——添加 / 移除目录、按目录折叠浏览技能卡片；Chat 会按问题自动匹配并注入相关 `SKILL.md`
3. **MCP Servers**：点「管理 MCP」打开弹窗——表单式添加 / 编辑 stdio server（`npx` / `node` / `python`）、启停、查看工具列表
4. AI 经 `mcp_call` 调用 MCP 工具时，仍会弹审批卡片

---

## 架构概览

```
┌────────────────────────────────────────────────────────┐
│  WebView (Tauri 2)                                     │
│  src/*.html + src/js/*  — 纯静态前端，无构建步骤        │
└────────────────────────────────────────────────────────┘
                          │  invoke()
                          ▼
┌────────────────────────────────────────────────────────┐
│  Tauri Commands  (src-tauri/src/commands/)             │
│  ai · agent · connection · database · history · probe   │
└────────────────────────────────────────────────────────┘
            │                  │                     │
            ▼                  ▼                     ▼
┌────────────────────────┐   ┌──────────────────────────┐
│  AI Layer              │   │  Database Layer          │
│  ai.rs   主备链 + 健康  │   │  database/  连接池        │
│  ai_metrics.rs 指标采集 │   │  probe_scheduler  探活   │
└────────────────────────┘   └──────────────────────────┘
            │
            ▼
┌────────────────────────────────────────────────────────┐
│  Agent Layer                                           │
│  本地工具 · 审批/信任 · Skill 注入 · stdio MCP 调用      │
└────────────────────────────────────────────────────────┘
```

- **前端**：纯静态 HTML/CSS/JS，没有 Vite/Webpack 之类的构建链——改完即生效
- **Rust 后端**：所有 Tauri commands 在 `src-tauri/src/commands/` 下分模块
- **AI 调用层**：`ai.rs` 负责主备切换 + 健康度跟踪；`ai_metrics.rs` 内存聚合 + JSONL 异步落盘
- **Agent 层**：`commands/agent.rs` 负责工具请求、权限评估、Skill 扫描、MCP stdio 调用和工具结果回喂
- **数据库层**：MySQL/PostgreSQL/Redis 各自的连接池 + 自动重连，探活调度器在后台周期 ping

更详细的当前架构与 Agent / Skill / MCP 运行模式见 [`aidoc/architecture.md`](aidoc/architecture.md)。

---

## 自定义品牌（克隆后改名）

aigo 的所有"品牌字段"集中在两个文件，改它们就行：

### `src-tauri/Cargo.toml`

| 字段 | 影响 |
|------|------|
| `name` | 二进制文件名、`.desktop` 的 `Exec=` / `Icon=` / `StartupWMClass=` |
| `description` | `.desktop` 的 `Comment=` |
| `authors` | 包元数据里的作者 |

### `src-tauri/tauri.conf.json.template`

| 字段 | 影响 |
|------|------|
| `productName` | 窗口标题、`.desktop` 的 `Name=` |
| `identifier` | 应用唯一 ID，影响系统数据目录 |
| `app.windows[0].title` | 窗口标题 |
| `bundle.targets` | 打哪些安装包 |
| `bundle.category` | `.desktop` 的 `Categories=`，KDE 应用菜单分类（开发类用 `DeveloperTool`） |

改完之后：

```bash
cd src-tauri && cargo generate-lockfile && cd ..  # 同步 Cargo.lock
npm run icons                                      # 重新生成图标
make build                                         # 出新包
```

### 版本号管理

```bash
make show-version              # 看当前版本
make set-version VERSION=1.2.3 # 一键同步到 Cargo.toml / package.json / tauri.conf.json / Cargo.lock / 设置页"关于"
```

`set-version` 会自动 `git commit` 版本变更，提交信息格式：`chore: bump version to X.Y.Z`。

---

## 配置文件存哪儿？

aigo 不会污染应用安装目录，按 XDG Base Directory 规范把"书签"和"书"物理分开：

| 概念 | Linux | macOS | Windows |
|------|-------|-------|---------|
| **书签（记录数据放哪儿）** | `~/.config/ai-go/config.json` | 系统 config dir | 系统 config dir |
| **书（用户数据）默认位置** | `~/.local/share/ai-go/` | `~/Library/Application Support/ai-go/` | `%LOCALAPPDATA%\ai-go\` |

书签位置永远固定，只记录"当前数据目录指向哪里"，永不参与迁移。数据目录可以在"设置 → 选择目录"里改到任意合法位置。

数据目录里的文件：

| 文件 | 内容 |
|------|------|
| `db_connections.json` | 已保存的数据库连接 |
| `llm_profiles.json` | AI 模型 profile + 主备链配置 |
| `llm_metrics.jsonl` | AI 调用指标日志（JSONL 流式） |
| `chat_sessions.json` | 聊天对话历史（多轮上下文 / 归档状态） |
| `agent_settings.json` | Chat Agent 审批策略、可信目录、Skill 目录、MCP server、永久信任 |
| `fields_*.json` | 各表字段说明配置 |
| `redis_virtual_dbs.json` | Redis 虚拟库定义 |
| `api_test_data.json` | 接口测试用例缓存 |
| 其它 `.json` | SQL 历史记录、pinned history 等 |

### 迁移的四层防线

在"设置 → 选择目录"改数据目录时走三步流程：**文件选择 → 安全性校验 → 只读预览 → 用户确认迁移**。四层防线（跟 py-muti-scrcpy 同一套算法）：

- **层 1｜目标黑名单**：系统根、`~/`、`~/.config` / `~/.local` 等 XDG 顶层、开发项目根目录（含 `package.json` / `.git` / `Cargo.toml` / `pyproject.toml` / `node_modules` / `go.mod` / `pom.xml`）一律拒绝。
- **层 2｜嵌套关系**：源和目标存在父子关系时拒绝。
- **层 3｜源==目标**：resolve 后相等直接 noop 返回。
- **层 4｜分类识别**：三档语义——
    - `known`：顶层 `.json` / `.jsonl` 文件（aigo 认识的数据结构）
    - `hidden`（以 `.` 开头，如 `.DS_Store` / `.git`）：**永不迁移**，仅在预览里列出让你知道
    - `unknown`（其它一切）：默认不动，勾选"连不认识的也一起迁"才搬，且**只搬顶层文件**——unknown 里的子目录结构未知，不递归展开，如需搬迁请手工 `mv`（跟 py-muti-scrcpy 项目的策略保持一致）

后端实现见 [`src-tauri/src/commands/config.rs`](src-tauri/src/commands/config.rs) 里的 `check_data_dir_safety` / `preview_data_migration` / `migrate_data_files`（Tauri command），前端 UI 在 [`src/js/settings/data-directory.js`](src/js/settings/data-directory.js)。同一套算法在 py-muti-scrcpy 项目（Python）里也有一份对齐实现：`automation/storage.py`。两个项目做的都是"迁数据目录"，不该维护两套逻辑。

---

## 应用图标

为减少仓库二进制图片体积，**Git 只跟踪一张 1024×1024 的源图**：`src/assets/app-icon-1024.png`。

其它图标全部本地生成、不入库：

| 生成物 | 用途 |
|--------|------|
| `src/assets/app-icon.png` | 标题栏、favicon |
| `src-tauri/icons/*` | Tauri 打包（`.png` / `.ico` / `.icns`） |

换 logo：替换 `app-icon-1024.png` → `npm run icons` → 验证 `npm run tauri build`。

---

## 开发者文档

- [`aidoc/architecture.md`](aidoc/architecture.md) — 当前软件架构、Chat Agent、主题防闪烁、Skill、MCP 运行模式
- [`src-tauri/src/README.md`](src-tauri/src/README.md) — Rust 模块详细说明

---

## 贡献

欢迎 issue / PR。提交前请确保：

- 提交信息走 `type(scope): summary` 格式（参考 git log）
- Rust 部分 `cargo check` 通过
- 不在提交信息里写 AI 工具署名（仓库维护者才是作者）

---

## 致谢

- [Tauri](https://tauri.app/) — 高效轻量的桌面应用框架
- [CodeMirror](https://codemirror.net/) — 浏览器内 SQL 编辑器
- [r2d2](https://github.com/sfackler/r2d2) / [mysql](https://github.com/blackbeam/rust-mysql-simple) / [redis-rs](https://github.com/redis-rs/redis-rs) — Rust 数据库生态

---

## 许可证

待定。

签名发布的 RPM 包对应公钥见 [`packaging/RPM-GPG-KEY-aigo-IanVzs.asc`](packaging/RPM-GPG-KEY-aigo-IanVzs.asc) ([说明](packaging/README.md))。
