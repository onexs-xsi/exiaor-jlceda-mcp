# exiaor-jlceda-mcp

通过标准输入输出（stdio）连接本机 MCP 客户端。服务支持按需查找能力、查看单项参数和直接调用。

## 构建与检查

使用 Rust 稳定工具链，在仓库根目录运行以下命令。

```powershell
cargo build --locked
cargo run --locked -- --help
cargo run --locked -- --version
cargo test --locked
```

`--version` 返回程序自身的名称和版本。参数无效时，程序将提示写入标准错误并以退出码 2 结束。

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
