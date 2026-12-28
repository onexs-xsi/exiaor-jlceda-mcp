# 缺陷反馈、诊断与崩溃上报

从中控台的「诊断与反馈」进入，或使用以下终端命令。测试电脑只需运行支持这些功能的程序，不需要 Git、Rust、EDA 或工程文件。程序不会在启动、连接、退出或发生异常时上传诊断数据。MCP 的四个入口均不提供上报或清空命令。

## 在测试电脑提交缺陷

带「反馈程序缺陷」的构建支持下面的流程。已发布的 v0.1.13 没有该表单。程序无法启动或没有这个入口时，可直接用[官网问题反馈](https://exiaor.onexs.xyz/#defect)。

1. 选择使用渠道与涉及模块。填写标题和实际现象，尽量补上复现步骤、预期结果和 EDA 版本。若已提交环境探针或异常记录，可把 32 位回执号填入关联回执。每张缺陷单独跟踪。
2. 点「预览缺陷报告」。正文包含你填写的内容，自动附加程序版本、构建提交标记、操作系统和架构。不会自动读取工程、剪贴板、日志、配对信息或其他报告。请将账号、路径、工程标识和密钥换成占位符。常见敏感文本会被拒绝，仍需自己逐项核对。
3. 查看完整 JSON、接收地址与编号，再单独确认发送。仅 Windows 可发送到 `https://exiaor.onexs.xyz/api/v1/jlceda/reports`。站点能看到来源 IP。缺陷报告仅管理员可读，按 90 个 UTC 自然日保留。
4. 收到确认后复制回执号。临时失败时留在原页面，检查后再用同一份预览重试。不要重复建单。正文只在内存中保留，编辑会使旧预览失效，离开页面后不能通过编号恢复正文。
5. 需要截图时去[官网](https://exiaor.onexs.xyz/#defect)，在反馈正文中注明回执号，粘贴已遮挡隐私的图片或手动添加附件（单条留言合计最多 5 MB）。官网留言由站长单独接收，和诊断报告的保留、回执机制分开。

### 终端提交缺陷

以下示例使用 PowerShell 7 和 UTF-8。先运行本机预览。八个字段都需传入字符串，未填写的可选项用空字符串。

```powershell
$exe = (Resolve-Path -LiteralPath '.\exiaor-jlceda-mcp.exe').Path
$form = @{
    channel = 'cli'
    module = 'editor'
    title = '列表没有显示当前窗口'
    steps = "打开桌面工程页`n点击刷新"
    expected = '显示当前可见窗口'
    actual = '列表为空'
    client_version = '4.1.140'
    related = ''
} | ConvertTo-Json -Compress
$p = $form | & $exe diagnostics preview defect --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$p.payload) { throw '预览失败' }
$p | ConvertTo-Json -Depth 8
```

确认上述内容和接收方，愿意发送时才执行下面的命令。保持表单和程序构建不变。程序重新生成内容核对 SHA-256，接收端只对编号及内容均相同的报告去重，不自动重试。

```powershell
$form | & $exe diagnostics send defect --stdin --report-id $p.report_id --confirm-sha256 $p.sha256
```

- `channel` 可填 `cli`、`plugin`、`file`、`general`。渠道表示问题发生场景，由提交人选择。
- `module` 可填 `main`、`terminal`、`mcp`、`console`、`catalog`、`editor`、`schematic`、`pcb`、`project`、`parts`、`file`、`state`、`diagnostics`、`other`。
- 标题最多 80 字符，步骤及实际现象各 480，预期 240。EDA 版本可填三或四段数字，关联回执号为 32 位小写十六进制。输入上限 8 KiB，含构建信息的紧凑 `data` 上限 1500 个 UTF-8 字节，完整请求上限 2 KiB。超限需缩短描述。
- 以下「恢复上次预览」只适用于环境探针与单条异常。终端重试缺陷需要保留原表单、编号和摘要。

## 在本机排查

```powershell
$exe = (Resolve-Path -LiteralPath '.\exiaor-jlceda-mcp.exe').Path
& $exe diagnostics probe
& $exe diagnostics history
```

- `probe` 只在请求时查看技术环境。它给出平台与架构、编译目标、位宽、程序版本、可选的源码提交前 12 位、调试与桌面功能、panic 策略，以及程序内置的本机、CLI、只读插件和文件读写能力数。若构建没有声明有效的 `EXIAOR_SOURCE_REVISION`，提交标记为 `unknown`。声明值不能证明程序可信。
- 选择只读插件模式时，本机探针显示 `cli=inactive`，跳过 CLI 程序探测。提交环境报告时沿用原有字段范围，未探测的 CLI 按 `unavailable` 表示，省略插件能力计数，不附带所选模式、配对码、快照、检索词或评估结果。
- `cli` 表示是否发现本机候选文件。中控台启动时只检查文件是否存在，Windows 下跳过 UNC 路径、映射网络盘和重解析点。手动探针的数据格式为 `schema=2`，新增 `cli_file_version`。在 Windows 上只读固定的数字文件版本，例如 `4.1.140`，第四段非零时保留。无候选、读不到版本或其他平台返回 `null`。不启动 EDA，不返回路径、厂商或描述文本。报告外层仍为 `schema=1`。
- 候选文件可能与已打开的窗口来自不同安装目录。请用 `check` 检查 MCP 连接，用 `editor.info` 或 `inspect` 核对目标工程及当前窗口版本。存储信息也不保证可以写入。
- `history` 读取本机的 Rust panic 记录，按小时标出 UTC 时间。记录含程序版本与编译来源、平台、进程角色、模块和粗略的代码区段。不会记录 panic 文本、堆栈、目录、工程、命令行、账号、设备标识或配置。中控台的记录列表按每条记录显示当时的提交标记和区段。未声明的提交保持 `unknown`，不会用当前程序的标记补填。
- 该机制包括工作线程中被捕获的 panic，也可能漏掉初始化前故障、系统强制结束、进程原生异常和无法写盘时的事件。本地没有记录不能证明程序未崩溃。

排查时先对照提交标记和模块，再查代码区段。已知源文件按每 16 行划分一个区段，从 1 开始。例如区段 3 对应第 33 至 48 行。区段 0 表示位置未知。多个文件可能对应同一区段，不能据此锁定唯一文件或根因。

记录保存在程序状态目录下的 `diagnostics` 子目录，Windows 默认使用当前用户的本地应用数据目录。设置了 `EXIAOR_JLCEDA_STATE` 时使用该目录。最多保留 8 条，启动、记录或查看时按 14 天清理。同一小时的记录按文件修改时间辅助排序和轮换，精确时间只在本机使用，不加入报告。

系统时钟回调后，时间晚于当前 UTC 小时的记录会暂时隐藏，状态显示 `partial`。这些记录不会因回调而自动删除，也不能发送。核对系统时间后重新查看。遇到不可读、损坏或非本程序记录的文件，状态可能为 `partial` 或 `unavailable`。程序不会替你清除这些文件。

## 单独预览并发送环境或异常报告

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

发送时会重新检查本机数据。`panic-N` 的序号以预览时为准。新增记录可能改变列表顺序，程序会在本机仍可读、未过期的记录中，按原编号和摘要查找能生成同一份报告的内容。不会把新排到该位置的其他内容发出去。如果已找不到该记录，或环境报告重新采集后内容发生变化，请重新预览。

程序不跟随重定向，不使用 Cookie 或用户账号进行身份认证。接收端仅接受限定字段，单份最多 2 KiB，使用 90 个 UTC 自然日的保留窗口，仅站点管理员可查。探针不会自动生成故障单。

仅确认接收后显示 `accepted`，请保留回执编号。断网或超时后可能已经送达。程序不自动重试。若需重试，请仍使用同一预览、编号及摘要，接收端对相同编号和内容去重。相同编号的不同内容会被拒绝。不要把上报命令加入启动脚本、客户端配置或自动批准规则。

### 在中控台遇到临时失败

未收到确认、暂时限流或接收端暂不可用时，留在原预览中即可选择「重新确认并发送」。如需离开页面，可先点「复制重试信息」。只有点击后才复制原预览的 `target`、`report_id`、`sha256` 三项 JSON，不含报告正文。请仅在本机保管，向他人查询接收结果只提供回执编号。

离开页面后，展开「恢复上次预览」，手动粘贴原重试信息并点「本机核对」。程序在本机重新生成候选报告，只有编号和摘要同时匹配才显示完整预览。它不会去服务器查询接收状态，也不会直接使用粘贴的内容发送报告。查看 JSON 和接收地址后，如需重试，仍要单独确认。

终端可使用同样的本机核对功能。标准输入只接收一份 UTF-8 JSON 对象，必须只有 `target`、`report_id` 和 `sha256` 三个字段，总长包含换行不超过 512 字节。不要把粘贴的内容当作命令执行。

```powershell
$retry = Read-Host '粘贴原预览的重试信息'
$p = $retry | & $exe diagnostics resume --stdin | ConvertFrom-Json -ErrorAction Stop
if ($LASTEXITCODE -ne 0 -or !$p.payload) { throw '未能恢复原预览，没有发送报告' }
$p | ConvertTo-Json -Depth 8
```

核对恢复出的完整报告后，如仍同意发送，再单独执行上文的 `diagnostics send` 命令。不要换用当前列表的序号或拼接另一份预览。报告字段改变、原记录已清除或过期时，无法恢复相同内容。两次异常若所有记录字段完全相同，只能核实报告内容相同，无法区分发生次数。新预览会产生新编号，接收端无法按旧编号去重。

## 清空本机记录

```powershell
& $exe diagnostics clear --confirm
```

只清空可核实的本机异常记录，包括因时钟异常而暂时隐藏的记录。不删除工程备份、操作记录或已提交的报告。
