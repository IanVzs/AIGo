<div align="center">

# aigo

**开发者的轻量桌面工作台 —— 约 10 MB，启动约 1 秒**

数据库 · 大模型测试台 · DeepSeek Harness · 本地搜索 · 19 个开发者工具

[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-stable-CE412B?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey)](#构建与安装)
[![License](https://img.shields.io/badge/license-MITNC--1.0-blue)](#许可证)

[功能亮点](#功能亮点) · [界面预览](#界面预览) · [快速上手](#快速上手) · [构建与安装](#构建与安装) · [数据存储](#数据存储)

</div>

---

## 项目定位

aigo 是基于 **Tauri 2 + Rust** 的开发者桌面工作台：前端是纯静态 HTML/CSS/JS，没有打包构建链；数据库连接池、HTTP 请求、AI 调用与流式解析、本地索引扫描、子 WebView 生命周期等重活全部交给 Rust。

- **轻量**：安装包约 10 MB（同等功能的 Electron 应用通常在 200 MB+），启动到可交互约 1 秒。
- **本地优先**：本地搜索离线可用，索引只存本机；除 Chat 内嵌 `dsh web` 外，不依赖 Python / Node 后台进程。在线 AI、IP 查询、短链等能力按需联网。
- **数据自持**：配置与数据集中在数据目录，可在设置中安全迁移；主题、字体、测试产物路径、搜索索引路径均可自定义。
- **跨平台**：Linux / macOS / Windows 共用前端与 Rust 业务逻辑，Chat 内嵌层按平台分别实现。

---

## 功能亮点

<table>
<tr>
<td width="50%" valign="top">

### Chat · 内嵌 DeepSeek Harness

- **原生子 WebView 承载**，不是 iframe：规避打包版中 `SameSite=Strict` 登录 cookie 被拦截的问题；位置与尺寸随窗口和标签页实时跟随，切走自动隐藏。
- **粘贴一次 token 即用**：把 `dsh web` 打印的 `http://127.0.0.1:3080/?token=…` 粘进 Chat 页即可；没在运行时可点「启动 dsh web」，应用自动拉起并抓取 token。
- **登录态复用**：cookie 默认保留 30 天，重启后可直接打开；token 失效时点「重新连接」，也可随时「浏览器打开」退回系统浏览器。
- Chat 页不再内置旧版对话、轻量 Agent 循环、对话记忆与 Skill / MCP 注入；设置页的「智能体权限」仅作旧版配置保留。

</td>
<td width="50%" valign="top">

### 大模型测试台 · 新增

- **供应商与模型**：管理名称、Base URL、API Key 与备注；Key 仅保存在后端，界面只显示脱敏值。支持一键拉取模型、搜索筛选、手动补充与本地缓存。
- **多协议 · 多模态**：文本 / 图片 / 视频 / 音频 / Embedding 五类测试；内置 13 种协议，覆盖 Chat Completions、Anthropic Messages、Responses、Gemini，以及小马算力、Wan、MiniMax-H3、Kling、Sand AI、火山方舟等视频协议，解析规则可另存为自定义协议。
- **请求完全可控**：表单改动自动同步到原始请求体，发送以原始请求体为准，可自由改写结构；支持覆盖请求路径与视频轮询路径。文本测试支持流式输出、TTL 缓存写入与思考强弱设置。
- **全过程可见**：实时请求日志、耗时、Token 用量、推理过程、原始分块与原始返回；协议不匹配时可直接对照原始报文排查。
- **异步任务与产物**：视频提交、自动 / 手动轮询、停止与导出 JSON；图片、视频、音频、向量结果自动落盘，目录可在「设置 → 数据存储」自定义。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 数据库管理 · MySQL / PostgreSQL / Redis

带 GUI 的数据库客户端，不是命令行包装：

- **三库统一管理**：独立连接池 + 自动重连；后台探活调度器周期 ping，实时显示在线 / 离线状态。
- **SQL 工作台**：CodeMirror 编辑器、执行历史与收藏置顶；常用 SQL / Redis 片段按分类保存；侧栏在连接树、表搜索、SQL 文件之间切换。
- **GUI 查询构建器**：chip 风格的字段 / WHERE / ORDER / LIMIT，不会写 SQL 也能查。
- **AI 生成 SQL**：把当前表名、字段、类型与约束喂给模型，自然语言回车直出。
- **数据浏览与编辑**：分页浏览、字段说明配置、详情编辑（带主键检测）；PostgreSQL 支持字段修改。

</td>
<td width="50%" valign="top">

### 本地搜索 · 新增

- **只读 · 离线 · 本机**：为指定目录建立「文件名 + 文本正文」索引，只读取文件内容，不修改、不上传；移除目录只清理对应索引。
- **搜索方式**：全部 / 文件名 / 内容三种范围；结果高亮、正文摘要、耗时与总数统计，支持「加载更多」；`↑` `↓` 选择、`Enter` 打开、`Ctrl`+`K` 聚焦搜索、`Esc` 清空，可一键打开或定位文件。
- **覆盖范围**：文件名全量索引；常见文本 / 代码 / 配置类文件建立正文索引。单文件正文最多读取前 256 KB，超过 2 MB 的文件仅索引文件名。
- **清爽扫描**：多目录管理、重新扫描与取消、实时进度；跳过隐藏项、敏感文件（如 `.env`、密钥库）以及 `.git`、`node_modules`、`target` 等目录，并遵循 `.gitignore` / `.cursorignore` / `.kensakuignore`。
- **索引可配置**：索引数据库是纯 Rust 的 redb 文件，路径可在「设置 → 数据存储」单独指定，也可随数据目录一起迁移。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 工具集 · 19 个高频小工具

```text
时间处理   时间戳转换
数据处理   JSON 格式化 · 文本对比
编码解码   URL 编解码
加密解密   MD5 加密
生成器     UUID · 密码 · 名字 · 身份证工具
图像处理   图片压缩 · 二维码（生成 + 解析）· 头像生成器
网络工具   IP 地址查询 · 短链接生成 · 域名解析
           HTTP Header 解析 · 路径参数解析
开发工具   接口测试（分组管理 + JS 测试脚本）
文档处理   PDF 拼接（拖拽排序）
```

工具页支持关键字搜索。每个工具都是独立的 `src/js/tools/*.js` 模块，新增文件、接入注册表并在 `tools.html` 引入脚本即可扩展。

</td>
<td width="50%" valign="top">

### 体验细节

- **主题**：浅色 / 深色 / 跟随系统；启动前同步套用主题，暗色下不闪白。
- **界面**：自绘 24 px 极简标题栏，跨平台统一观感；UI 字体与等宽字体可分别配置，自动探测系统已装字体。
- **可控**：DevTools 默认关闭，可在设置中开启；测试产物目录、本地搜索索引目录均可单独指定。
- **跨平台**：Linux / macOS / Windows 共用前端与 Rust 业务逻辑；Chat 内嵌层按平台分别实现。

</td>
</tr>
</table>

---

## 界面预览

<table>
<tr>
<td width="50%" align="center" valign="top">
  <a href="screenshot/llm-test.png"><img src="screenshot/llm-test.png" alt="aigo 大模型测试台" width="100%" /></a>
  <br />
  <sub><b>大模型测试台</b> · 多供应商、多协议、多模态，原始请求与响应全程可见</sub>
</td>
<td width="50%" align="center" valign="top">
  <a href="screenshot/local-files.png"><img src="screenshot/local-files.png" alt="aigo 本地搜索" width="100%" /></a>
  <br />
  <sub><b>本地搜索</b> · 文件名与正文只读索引，离线快搜本机文件</sub>
</td>
</tr>
<tr>
<td width="50%" align="center" valign="top">
  <a href="screenshot/dsh.png"><img src="screenshot/dsh.png" alt="aigo Chat 内嵌 DeepSeek Harness" height="260" /></a>
  <br />
  <sub><b>Chat · DeepSeek Harness</b> · 原生子 WebView 内嵌，登录态复用</sub>
</td>
<td width="50%" align="center" valign="top">
  <a href="screenshot/tools.png"><img src="screenshot/tools.png" alt="aigo 工具集" height="260" /></a>
  <br />
  <sub><b>工具集</b> · 19 个高频小工具，支持关键字搜索</sub>
</td>
</tr>
<tr>
<td colspan="2" align="center" valign="top">
  <a href="screenshot/db-browser.png"><img src="screenshot/db-browser.png" alt="aigo 数据库浏览界面" width="78%" /></a>
  <br />
  <sub><b>数据库浏览</b> · 连接树、多 Tab、AI 生成 SQL 与表数据浏览（图中为示例数据）</sub>
</td>
</tr>
</table>

---

## 快速上手

> 左侧栏自上而下：**工具 · 本地搜索 · 数据库 · Chat · 大模型测试台 · 设置**。

### 大模型测试台

1. 点左侧栏烧瓶图标进入「大模型测试台」→ 右上角「+ 新增供应商」，填写名称、Base URL 与 API Key。OpenAI 兼容类一般填到 `/v1`，Gemini 填到 `/v1beta`。
2. 选中供应商 →「一键拉取模型」；接口不返回列表或列表不全时，用「+ 手动添加」补充模型 ID 与类型。
3. 在右侧选择模型类型与协议，填写表单或直接修改原始请求体，点「发送测试」。
4. 文本可勾选流式；视频会显示轮询时间线，可停止、手动轮询、导出 JSON 或打开产物目录。请求异常时展开「原始分块数据 / 原始返回数据」，或点右上角「后端日志」。

### 本地搜索

1. 点左侧栏放大镜图标进入「本地搜索」→「+ 添加」选择要索引的文件夹，可添加多个目录。
2. 点「扫描索引」建立索引；扫描中可取消，左侧会显示已索引文件数、含正文数、索引占用与最近扫描时间。
3. 输入关键词搜索，按需切换「全部 / 文件名 / 内容」；`↑` `↓` 选择、`Enter` 打开、`Ctrl`+`K` 聚焦搜索、`Esc` 清空。

### Chat（DeepSeek Harness）

1. 安装 dsh（已装可跳过）：`npm install -g @deepseek-ai/dsh`
2. 任选其一：
   - 在终端运行 `dsh web`，复制它打印的 `http://127.0.0.1:3080/?token=…`，粘进 Chat 页点「连接」；
   - 或直接点 Chat 页的「启动 dsh web」，应用会自动拉起并抓取 token。
3. 连上后 dsh 界面直接内嵌在窗口里；登录 cookie 默认保留 30 天，下次启动可直接打开。
4. dsh 重启导致 token 失效时，点「重新连接」换最新的 URL；需要时可以点「浏览器打开」退回系统浏览器。

> 「设置 → AI 模型」与「大模型测试台」的供应商相互独立：前者供 SQL 生成与模型连通性测试使用，后者是独立的测试工作台。旧版内置对话与 Agent 相关数据仅作兼容保留。

### 数据库与 AI SQL

1. **接入数据库**：点左侧栏数据库图标 →「+」→ 选 MySQL / PostgreSQL / Redis → 填写连接 URL：
   - MySQL：`mysql://user:pass@host:3306/dbname`
   - PostgreSQL：`postgres://user:pass@host:5432/dbname`
   - Redis：`redis://host:6379`

   保存后双击连接，选择 database 与表开始浏览。
2. **配置 SQL 用模型**：「设置 → AI 模型 → + 新增模型」，填写名称、模型 ID、Base URL、API Key；创建后「设为主模型」，可选备用模型并勾选「加入备用」构建主备链。
3. **用 AI 写 SQL**：打开一张表 → 在 SQL 编辑器上方的自然语言输入框写需求（例：「按 created_at 倒序取最近 10 条」）→ 按 `Enter`，AI 结合当前表结构生成 SQL 并填入编辑器 → 检查无误后执行。

---

## 构建与安装

### 从源码运行

需要 **Node.js 18+**、**Rust stable**，以及 Tauri 2 的系统前置依赖。

<details>
<summary><b>Linux 系统依赖</b></summary>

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
<summary><b>macOS / Windows 系统依赖</b></summary>

**macOS**

```bash
xcode-select --install
```

**Windows**

安装 [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 并勾选「使用 C++ 的桌面开发」。WebView2 一般系统自带；老系统请到微软官网补装。

</details>

**安装 Rust（stable）**

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

**克隆并启动**

```bash
git clone https://github.com/IanVzs/AIGo.git
cd AIGo
make init     # 补齐工具链与依赖（Windows 走 winget / Chocolatey）
make run      # 首次启动自动复制配置模板 + 生成图标
```

> `make init` 会检测并安装缺失的 Node.js 18+、Rust stable、Visual Studio C++ Build Tools（Windows）、WebView2、NSIS，然后执行 `npm install`，已安装的工具会自动跳过。Windows 还需先装好 GNU make（如 `choco install make -y`）。

### 打包与安装

```bash
make build     # 在 src-tauri/target/release/bundle/ 生成安装包
make install   # 构建并安装到本机（Windows: MSI / NSIS；Linux: RPM / DEB；macOS: DMG）
```

Linux 默认输出 `.deb` 与 `.rpm`；Windows 默认输出 NSIS，改打 MSI 用 `make build WIN_BUNDLE_TARGET=msi`。想要其它格式，可在 `src-tauri/tauri.conf.json.template` 的 `bundle.targets` 中选择：

| 平台 | 可选 target |
|------|-------------|
| Linux | `deb`, `rpm`, `appimage` |
| Windows | `msi`, `nsis` |
| macOS | `app`, `dmg` |

> 安装包需在对应平台构建；本地生成的 `src-tauri/tauri.conf.json` 会按当前平台自动修正 `bundle.targets`。

---

## 架构概览

```text
src/*.html + src/js/*             纯静态前端，无构建步骤
        │  invoke() / Channel
        ▼
Tauri Commands  src-tauri/src/commands/
  ai · database · dsh · llm_test · local_search · config · history · http_send · pdf
        │
        ▼
Rust 内核
  ai.rs / ai_metrics.rs            主备链 · 健康度 · 调用指标
  database/ · probe_scheduler.rs   连接池 · 自动重连 · 后台探活
  vendor/kensaku                   忽略规则解析 · 文本抽取
```

- **前端**：纯静态 HTML/CSS/JS，没有 Vite / Webpack 之类的构建链——改完即生效；流式 AI 走 Tauri `Channel`。
- **AI 调用层**：`ai.rs` 负责主备切换与健康度跟踪，`ai_metrics.rs` 做内存聚合 + JSONL 异步落盘；`commands/llm_test.rs` 是独立的测试台后端，负责供应商 / 协议管理、多模态请求、SSE 解析、视频轮询与产物落盘。
- **本地搜索层**：`commands/local_search.rs` 负责只读索引、扫描与查询；jwalk 并行遍历、rayon 并行抽取、redb 存储索引，忽略规则与文本抽取来自迁入的 `vendor/kensaku`。
- **数据库层**：MySQL / PostgreSQL / Redis 各自的连接池 + 自动重连，探活调度器在后台周期 ping。
- **旧版模块**：`commands/agent.rs`、`commands/chat_store.rs` 等仍在仓库中，仅作兼容保留，Chat 页已由 dsh 承载。

<details>
<summary><b>Chat 子 WebView 的三端实现差异</b></summary>

dsh 的登录 cookie 是 `HttpOnly; SameSite=Strict`，而应用页面源是 `tauri.localhost`。用普通 iframe 嵌 `127.0.0.1:3080` 属于跨站，打包版里 cookie 会被浏览器拦截；Chat 页因此统一用**原生子 WebView（顶层浏览上下文）**承载，平台差异只在「怎么把它摆到 Chat 页的位置」。

| 平台 | 承载方式 | 定位方式 |
|---|---|---|
| **Windows / macOS** | `Window::add_child` 创建 Tauri 子 WebView | `set_position` / `set_size` 按前端上报的 stage 矩形（逻辑像素）摆放；创建放在独立线程，避免 `add_child` 回主线程死锁 |
| **Linux（GTK）** | 同样是子 WebView，但 Tauri 会把它 pack 进窗口默认的 `GtkBox` | 把 dsh 的 GTK widget 摘下，挂到覆盖整窗的 `GtkOverlay → GtkFixed`，用 `halign/valign + 四边 margin` 收窄到 stage 矩形；纯客户端布局，Wayland / X11 一致 |

共同部分：

- `chat.html` 只负责状态与矩形上报；切到其它标签页调用 `dsh_hide`，窗口缩放时重报矩形。
- 认证：`token → cookie`，cookie 默认 30 天；`dsh_session.json` 只记录「曾成功登录」，用于重启后免 token 直接打开；「重新连接」会销毁子 WebView 并清掉内存里的旧 token URL。
- dsh 未运行时一键拉起：Windows 走 `cmd /C`，Unix 走交互式 bash（继承 `~/.bashrc` 的 `PATH`），并从 stdout 解析 `dsh web: http://…`。
- 子 WebView API 依赖 Tauri 的 `unstable` feature，`Cargo.toml` 中已开启。

</details>

---

## 数据存储

aigo 不会污染安装目录，按 XDG Base Directory 规范把「书签」和「书」分开存放：

| 概念 | Linux | macOS | Windows |
|------|-------|-------|---------|
| **书签（记录数据在哪里）** | `~/.config/ai-go/config.json` | 系统 config 目录 | 系统 config 目录 |
| **数据目录（默认位置）** | `~/.local/share/ai-go/` | `~/Library/Application Support/ai-go/` | `%LOCALAPPDATA%\ai-go\` |

书签位置固定，只记录「当前数据目录指向哪里」，永不参与迁移。数据目录可在「设置 → 数据存储 → 配置存储目录」中修改。

### 数据目录里有什么

| 文件 / 目录 | 内容 |
|-------------|------|
| `db_connections.json` | 已保存的数据库连接 |
| `llm_profiles.json` · `llm_metrics.jsonl` | SQL 用 AI 模型配置（含主备链）· 调用指标日志 |
| `dsh_session.json` | 曾成功连接 dsh 的标记（重启后免 token 直接打开） |
| `llm_test_providers.json` | 大模型测试台的供应商、API Key 与本地缓存的模型列表 |
| `llm_test_protocols.json` · `llm_test_config.json` | 自定义协议解析规则 · 测试产物路径设置 |
| `llm_test_artifacts/` | 默认测试产物目录：图片 / 视频 / 音频 / 向量 |
| `local_search_config.json` | 本地搜索索引路径设置 |
| `local_search/` | 默认索引目录：`roots.json`（搜索目录）+ `index.redb`（redb 索引库） |
| `logs/app.log` | 后端运行日志，含测试台完整请求与响应记录 |
| `fields_*.json` · `redis_virtual_dbs.json` · `api_test_data.json` | 各表字段说明 · Redis 虚拟库定义 · 接口测试用例缓存 |
| 其它 `.json` | SQL 历史记录、收藏、SQL / Redis 片段等 |
| `agent_settings.json` · `chat_sessions.json` | 旧版内置 Chat / Agent 数据，仅作兼容保留，已不再被 Chat 页消费 |

> 测试产物路径与本地搜索索引路径都可以在「设置 → 数据存储」中单独指定，留空则使用数据目录下的默认位置。

### 安全迁移

在「设置 → 数据存储」修改数据目录时，流程为：**选择目录 → 安全校验 → 只读预览 → 确认迁移**。

- **目录校验**：拒绝系统根目录、用户主目录、XDG / 系统目录以及开发项目根目录（含 `package.json`、`.git`、`Cargo.toml` 等标记）；源与目标存在嵌套关系时拒绝，源等于目标时直接 noop。
- **分类迁移**：默认迁移可识别的顶层 `.json` / `.jsonl` 文件，以及本地搜索索引目录；以 `.` 开头的隐藏项永不迁移；其它目录不会递归展开，勾选「把不认识的东西也一起迁」后也只额外搬移其它顶层文件。
- **本地搜索**：索引在旧数据目录内（默认位置或自定义在其中的路径）时随迁移整体搬走，并自动把配置改写到新位置；索引在数据目录外则原地保留。扫描进行中会拒绝迁移，请先完成或取消扫描。
- **事务保障**：迁移由后端以事务方式完成——先把选中项复制到目标暂存区并校验，再换入正式位置并把源项移入备份区；全部成功后才原子更新书签并切换运行目录。任一步失败都会回滚；极端情况下回滚受阻也会保留全部副本、不删除任何数据，不会出现「文件搬了但目录没切」或只搬一半的情况。

> 默认放在数据目录下的测试产物 `llm_test_artifacts/` 与日志 `logs/` 属于普通目录，不会随配置一起迁移；需要保留时请手动转移到新位置，或提前把测试产物路径固定到独立磁盘。实现见 [`src-tauri/src/commands/config.rs`](src-tauri/src/commands/config.rs) 与 [`src/js/settings/data-directory.js`](src/js/settings/data-directory.js)。

---

## 开发者指南

### 自定义品牌（克隆后改名）

**`src-tauri/Cargo.toml`**

| 字段 | 影响 |
|------|------|
| `name` | 二进制文件名、`.desktop` 的 `Exec=` / `Icon=` / `StartupWMClass=` |
| `description` | `.desktop` 的 `Comment=` |
| `authors` | 包元数据里的作者 |

**`src-tauri/tauri.conf.json.template`**

| 字段 | 影响 |
|------|------|
| `productName` | 窗口标题、`.desktop` 的 `Name=` |
| `identifier` | 应用唯一 ID，影响系统数据目录 |
| `app.windows[0].title` | 窗口标题 |
| `bundle.targets` | 打哪些安装包 |
| `bundle.category` | `.desktop` 的 `Categories=`，开发类用 `DeveloperTool` |

改完后重新生成锁文件、图标并打包：

```bash
cd src-tauri && cargo generate-lockfile && cd ..  # 同步 Cargo.lock
npm run icons                                      # 重新生成图标
make build                                         # 出新包
```

### 版本号管理

```bash
make show-version               # 查看当前版本
make set-version VERSION=1.2.3  # 同步版本号并自动提交
```

`set-version` 会同步 `package.json`、`Cargo.toml`、`Cargo.lock` 与设置页兜底版本，并自动提交 `chore: bump version to X.Y.Z`；安装包版本统一取 `package.json`。

### 应用图标

为减少仓库二进制图片体积，**Git 只跟踪一张 1024×1024 的源图**：`src/assets/app-icon-1024.png`。标题栏 / favicon 使用的 `src/assets/app-icon.png` 与打包用的 `src-tauri/icons/*`（`.png` / `.ico` / `.icns`）全部在本地生成、不入库。换 Logo：替换源图 → `npm run icons` → `make build`。

---

## 贡献

欢迎 issue / PR。提交前请确保：

- 提交信息走 `type(scope): summary` 格式（参考 `git log`）
- Rust 改动通过 `cargo check`
- 不在提交信息里写 AI 工具署名（仓库维护者才是作者）

---

## 致谢

- [Tauri](https://tauri.app/) — 高效轻量的桌面应用框架
- [CodeMirror](https://codemirror.net/) — 浏览器内 SQL 编辑器
- [r2d2](https://github.com/sfackler/r2d2) / [mysql](https://github.com/blackbeam/rust-mysql-simple) / [redis-rs](https://github.com/redis-rs/redis-rs) — Rust 数据库生态
- [redb](https://github.com/cberner/redb) — 纯 Rust 嵌入式键值库，本地搜索索引存储（MIT OR Apache-2.0）
- [jwalk](https://github.com/Byron/jwalk) — 本地搜索的并行目录遍历（MIT）
- [rayon](https://github.com/rayon-rs/rayon) — 本地搜索正文抽取的并行任务（MIT OR Apache-2.0）
- [kensaku](https://github.com/yjid/kensaku) — 本地搜索的忽略规则解析（`.gitignore` / `.cursorignore` / `.kensakuignore`）与文本抽取（UTF-16 / Markdown / RTF）原样迁入 `src-tauri/vendor/kensaku/`（MIT，Copyright (c) 2026 Yash Jangid，许可证见同目录 `LICENSE`）；整盘扫描裁剪与云占位保护策略参考其 `indexer/walker.rs`

---

## 许可证

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)，SPDX：`LicenseRef-MITNC-1.0`。

在 MIT 基础上增加「No Claude」排除条款：不向 Anthropic, PBC 及其关联方授予任何权利，再分发或衍生作品须继续携带该条款。因此本项目属于 source-available，不是 OSI 认可的开源许可证（GitHub 会识别为 NOASSERTION），完整条款见 [`LICENSE`](LICENSE)。

签名发布的 RPM 包对应公钥见 [`packaging/RPM-GPG-KEY-aigo-IanVzs.asc`](packaging/RPM-GPG-KEY-aigo-IanVzs.asc)（[说明](packaging/README.md)）。
