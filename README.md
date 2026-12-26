# exiaor-jlceda-mcp

通过嘉立创 EDA 专业版自带的 CLI 读取当前编辑器版本和工程身份。也支持通过标准输入输出（stdio）连接本机 MCP 客户端。

## 构建与检查

使用 Rust 稳定工具链，在仓库根目录运行以下命令。

```powershell
cargo build --locked
cargo run --locked -- --help
cargo run --locked -- --version
cargo test --locked
```

`--version` 返回程序自身的名称和版本。参数无效时，程序将提示写入标准错误并以退出码 2 结束。

## 读取已打开的工程

已在 Windows 桌面版 V4.1.140 的在线窗口验证。请先在桌面 EDA 中打开目标工程，将命令中的示例名称替换为实际工程名。

```powershell
cargo run --locked -- inspect --project "示例电源板"
```

程序默认使用 Windows 的 `%ProgramFiles%\lceda-pro\lceda-pro.exe`。如安装在其他位置，可将环境变量 `EXIAOR_JLCEDA_CLI` 设为可信的官方客户端可执行文件的绝对路径。

成功时标准输出为一个 JSON 对象。

| 字段 | 含义 |
|---|---|
| `editor_version` | 编辑器环境接口返回的版本 |
| `project` | 当前工程的显示名称 |
| `project_id` | 当前工程的唯一标识 |
| `mode` | 所选窗口的运行模式 |

仅使用用户打开的、运行中且非隐藏的窗口，按窗口标题中的工程名精确匹配。可在工程名后追加 `--project-id <id>` 核对已知身份。没有匹配窗口、多个窗口重名或两次读取不一致时停止，错误写入标准错误，退出码为 1。不会自动打开工程、切换模式、导出文件或保存改动。工程名和 ID 属于本地工程信息，公开分享输出前请移除。

## 连接 MCP 客户端

将客户端的启动程序指向构建出的可执行文件，参数设为 `serve`。以下为 Windows 上的配置示例，请将示例路径换成本机实际路径。

```json
{
  "mcpServers": {
    "exiaor-jlceda-mcp": {
      "command": "<absolute-path>/target/debug/exiaor-jlceda-mcp.exe",
      "args": ["serve"]
    }
  }
}
```

客户端负责启动和关闭进程。直接在终端运行 `serve` 时，程序会等待 MCP 请求。标准输出只传递协议消息。

| 工具 | 参数示例 | 结果 |
|---|---|---|
| `eda_find` | `{"query":"服务版本"}` | 查找匹配的只读能力 |
| `eda_schema` | `{"id":"server.info"}` | 查看该能力的输入结构和返回字段 |
| `eda_read` | `{"id":"server.info"}` | 直接读取 MCP 程序名称和版本，无需启动编辑器 |
| `eda_find` | `{"recent":true}` | 列出本次连接成功使用的能力，最近使用的排在前面 |

已知能力 ID 和参数时可跳过查找。最近使用记录只在当前进程的内存中保留 ID，不保存传入的参数和返回内容。
