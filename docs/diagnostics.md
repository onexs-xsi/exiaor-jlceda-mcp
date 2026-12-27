# 诊断与崩溃上报

从中控台的「诊断与反馈」进入，或使用以下终端命令。无需打开 EDA 或指定工程。程序不会在启动、连接、退出或发生异常时上传诊断数据。MCP 的四个入口均不提供上报或清空命令。

## 在本机排查

```powershell
$exe = (Resolve-Path -LiteralPath '.\exiaor-jlceda-mcp.exe').Path
& $exe diagnostics probe
& $exe diagnostics history
```

- `probe` 只在请求时查看技术环境。它给出平台与架构、编译目标、位宽、程序版本、可选的源码提交前 12 位、调试与桌面功能、panic 策略，以及程序内置的本机、CLI 和文件读写能力数。若构建没有声明有效的 `EXIAOR_SOURCE_REVISION`，提交标记为 `unknown`。声明值不能证明程序可信。
- `cli` 只检查配置的本机候选文件是否存在，不执行它。已找到不代表桌面窗口、版本或项目已核实。请用 `check` 检查 MCP 连接，用 `inspect` 核对目标工程。存储信息也不保证可以写入。
- `history` 读取本机的 Rust panic 记录，按小时标出 UTC 时间。记录含程序版本与编译来源、平台、进程角色、模块和粗略的代码区段。不会记录 panic 文本、堆栈、目录、工程、命令行、账号、设备标识或配置。区段 0 表示位置未知。多个文件可能对应同一区段。
- 该机制包括工作线程中被捕获的 panic，也可能漏掉初始化前故障、系统强制结束、进程原生异常和无法写盘时的事件。本地没有记录不能证明程序未崩溃。

记录保存在程序状态目录下的 `diagnostics` 子目录，Windows 默认使用当前用户的本地应用数据目录。设置了 `EXIAOR_JLCEDA_STATE` 时使用该目录。每次最多保留 8 条，启动、记录或查看时按 14 天清理。遇到不可读、损坏或非本程序记录的文件，状态可能为 `partial` 或 `unavailable`。程序不会替你清除这些文件。

## 预览并决定是否发送

先选本次的环境探针 `probe` 或 `history` 中从 1 开始数的单条 `panic-1` 至 `panic-8`。以下命令只生成完整预览，不联网。

```powershell
$p = & $exe diagnostics preview probe | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '未能生成预览' }
$p | ConvertTo-Json -Depth 8
```

请查看 `payload` 的全部内容、编号、接收地址和用途。报告用于排查本程序的环境问题和异常。预览会为这次报告随机生成回执编号。HTTP 连接会让接收站点看到来源 IP。报告正文不含设备身份，程序不会附带截图、任意文本、其他服务配置或本机日志。

**以下步骤会发送报告。** 仅 Windows 可用。确认愿意把这一份预览发送到 `https://exiaor.onexs.xyz/api/v1/jlceda/reports` 后，再单独运行。

```powershell
& $exe diagnostics send $p.target --report-id $p.report_id --confirm-sha256 $p.sha256
```

发送时会重新读取选中的内容并核对预览摘要。内容改变或记录过期请重新查看。程序不跟随重定向，不使用 Cookie 或用户账号进行身份认证。接收端仅接受限定字段，单份最多 2 KiB，使用 90 个 UTC 自然日的保留窗口，仅站点管理员可查。探针不会自动生成故障单。

仅确认接收后显示 `accepted`，请保留回执编号。断网或超时后可能已经送达。程序不自动重试。若需重试，请仍使用同一预览、编号及摘要，接收端对相同编号和内容去重。相同编号的不同内容会被拒绝。不要把上报命令加入启动脚本、客户端配置或自动批准规则。

## 清空本机记录

```powershell
& $exe diagnostics clear --confirm
```

只清空可核实的本机异常记录，不删除工程备份、操作记录或已提交的报告。
