# Tauri Rust 后端代码结构说明

## 目录结构

```
src-tauri/src/
├── lib.rs                 # 主入口文件，负责应用初始化和Tauri配置
├── database/              # 数据库相关模块
│   ├── mod.rs         # 模块导出
│   ├── models.rs       # 数据模型定义
│   └── manager.rs      # 连接管理器
├── commands/              # Tauri命令模块
│   ├── mod.rs         # 模块导出
│   ├── connection.rs   # 连接相关命令
│   └── database.rs     # 数据库操作命令
├── backend/              # Python后端管理模块
│   ├── mod.rs         # 模块导出
│   └── manager.rs      # 后端进程管理器
└── utils/                # 工具函数模块
    ├── mod.rs         # 模块导出
    └── misc.rs        # 杂项工具函数
```

## 模块说明

### 1. database 模块
负责数据库相关的数据模型和连接管理。

- **models.rs**: 定义所有数据结构
  - `DatabaseConnection`: 数据库连接信息
  - `DatabaseInfo`: 数据库信息
  - `TableField`: 表结构字段
  - `TableDataResponse`: 表数据响应

- **manager.rs**: 连接管理器
  - `get_connections_map()`: 获取连接映射
  - `save_connection()`: 保存连接
  - `get_all_connections()`: 获取所有连接
  - `delete_connection()`: 删除连接
  - `get_connection()`: 获取指定连接

### 2. commands 模块
包含所有Tauri命令，前端通过`invoke`调用这些命令。

- **connection.rs**: 连接管理命令
  - `save_connection`: 保存新连接
  - `get_connections`: 获取所有连接
  - `delete_connection`: 删除连接

- **database.rs**: 数据库操作命令
  - `get_databases`: 获取数据库列表
  - `get_table_structure`: 获取表结构
  - `get_table_data`: 获取表数据

### 3. backend 模块
负责Python后端进程的管理。

- **manager.rs**: 后端管理器
  - `is_backend_available()`: 检查后端是否可用
  - `start_backend()`: 启动Python后端
  - `stop_backend()`: 停止Python后端
  - `restart_backend()`: 重启Python后端
  - `check_backend_status()`: 检查后端状态
  - `cleanup()`: 清理资源
  - `check_backend_status()`: Tauri命令
  - `restart_backend()`: Tauri命令

### 4. utils 模块
工具函数模块。

- **misc.rs**: 杂项工具函数
  - `greet`: 问候命令
  - `log_frontend_message`: 前端日志记录

### 5. lib.rs
主入口文件，负责：
- 模块导入和导出
- Tauri应用初始化
- 命令处理器注册
- 应用生命周期管理
- 窗口事件处理

## 添加新功能

### 添加新的数据模型
1. 在 `database/models.rs` 中定义结构体
2. 在 `database/mod.rs` 中导出

### 添加新的Tauri命令
1. 在 `commands/` 下创建新文件或添加到现有文件
2. 使用 `#[tauri::command]` 宏标记函数
3. 在 `commands/mod.rs` 中导出
4. 在 `lib.rs` 的 `invoke_handler` 中注册

### 添加新的工具函数
1. 在 `utils/` 下创建新文件
2. 在 `utils/mod.rs` 中导出

### 添加新的管理器
1. 创建新的模块目录
2. 实现管理器逻辑
3. 在模块的 `mod.rs` 中导出
4. 在 `lib.rs` 中导入使用

## 代码规范

1. **模块化**: 每个功能模块独立，职责单一
2. **可扩展**: 易于添加新功能，不影响现有代码
3. **可维护**: 代码结构清晰，易于理解和修改
4. **类型安全**: 使用Rust的类型系统确保代码安全
5. **错误处理**: 使用 `Result` 类型处理可能的错误

## 注意事项

1. 所有Tauri命令必须使用 `#[tauri::command]` 宏标记
2. 命令函数必须在 `lib.rs` 的 `invoke_handler` 中注册
3. 使用 `pub mod` 导出模块，使用 `pub use` 导出公共接口
4. 避免循环依赖，保持模块间的单向依赖关系
