# exiaor-jlceda-mcp

EXIAOR JLCEDA MCP 的 Rust 命令行程序。使用支持 Rust 2024 edition 的稳定工具链，在仓库根目录运行以下命令。

```powershell
cargo build --locked
cargo run --locked -- --help
cargo run --locked -- --version
cargo test --locked
```

`--version` 返回程序自身的名称和版本。参数无效时，程序将提示写入标准错误并以退出码 2 结束。
