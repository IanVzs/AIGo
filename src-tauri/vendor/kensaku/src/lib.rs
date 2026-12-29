//! 取自 [yjid/kensaku](https://github.com/yjid/kensaku)（MIT，Copyright (c) 2026 Yash Jangid）
//! 上游版本：kensaku v1.0.21（master 分支快照，2026-12-29 拉取）。
//!
//! 目录结构与上游 `src-tauri/src/` 保持一致，文件名、内容均原样迁入；
//! 上游使用 edition 2024（let chains），所以这里作为独立 crate 编译，不做改写。
//! 已迁入：
//! - `indexer/ignore.rs`   `.gitignore` / `.cursorignore` / `.kensakuignore` 解析与匹配
//! - `indexer/extract/text.rs`、`indexer/extract/markdown.rs` 文本 / Markdown / RTF 抽取
//!
//! 许可证原文见同目录 `LICENSE`。

pub mod indexer;
