# exiaor-jlceda-mcp

[下载 Windows x64 便携包](https://github.com/onexs-xsi/exiaor-jlceda-mcp/releases/latest) · [快速上手](QUICKSTART.zh-CN.md) · [官网](https://exiaor.onexs.xyz/) · [使用指南](https://exiaor.onexs.xyz/wiki/) · [给 AI 的部署说明](https://exiaor.onexs.xyz/ai-setup.md)

通过 Windows 中控台、MCP 客户端或终端，使用嘉立创 EDA 专业版自带的 CLI 核对工程、检查原理图、导出资料和执行预览过的变更。在没有桌面 EDA 的环境中，也可以独立创建、读取和修改 `.eprj3` 目录工程。

**首次使用预览版**，建议先用「文件工程 → 构建示例」试一遍预览、确认和回读。使用自己的工程前请保留备份。

1. 在 [GitHub 最新发布页](https://github.com/onexs-xsi/exiaor-jlceda-mcp/releases/latest)的 **Assets** 中下载 `exiaor-jlceda-mcp-<数字版本>-windows-x64.zip` 和同一版本的 `SHA256SUMS.txt`。选择带 `windows-x64` 的便携包，GitHub 自动生成的源码包不含可执行程序。
2. 按[快速上手](QUICKSTART.zh-CN.md#1-解压并自检)核对 ZIP 的 SHA-256。确认一致后完整解压到新的本机目录，双击 `exiaor-jlceda-mcp.exe`，在「客户端接入」查看本机自检。运行便携包无需 Rust 或 Python。

若发布页暂无可用包，可按[固定提交构建与接入](docs/ai-setup.md)从源码构建。使用该脚本构建 Windows 中控台时加 `-WithDesktop`。

### 按任务查用法

| 想完成的任务 | 入口 |
|---|---|
| 查看新版本、下载到新目录，或复核已有升级包 | [GitHub 在线升级](docs/github-update.md) · [离线核验与交接](docs/offline-update.md) |
| 从固定源码构建或连接已有程序，预览、应用和还原客户端配置 | [AI 辅助部署](docs/ai-setup.md) |
| 在测试电脑提交缺陷、关联环境或异常回执、补交脱敏截图 | [诊断与反馈](docs/diagnostics.md) |
| 在本机检索整个工程的器件和图元，汇总网络，对照原理图和 PCB | [只读插件的安装与连接设置](extension/README.md) |
| 核实同名窗口、切换图纸、查询选区、查看原生画布、保存与重开 | [桌面窗口与图面](docs/desktop.md) |
| 在同一终端进程中顺序查找、调用和检查结果 | [连续请求和大结果写出](docs/terminal-batch.md) |
| 按脚号接线、预检多根导线、带线移动、绘制圆弧、批改文字和位号 | [原理图操作](docs/schematic-workflows.md) |
| 由实例追溯库对象、按规格选型、对照料号和用量 | [器件和用料报告](docs/parts-and-report.md) |
| 从焊盘和网表查到指定路径、摆件和覆铜 | [桌面 PCB 操作](docs/pcb-workflows.md) |
| 不运行桌面客户端，处理一份目录工程 | [独立文件渠道](#独立读取-eprj3-目录工程) |

桌面连接同一时间只用一种模式。默认使用 **V4 官方 CLI**，在线和离线工程都在已打开的 EDA 窗口里完成操作。也可在「设置 → 桌面连接」选择**只读插件**。插件默认关闭，可自行选择 EDA 版本，实际可用功能取决于编辑器提供的接口。未配对、断开或接口不可用时不会自动改走 CLI。文件工程始终独立。

使用[本机连接扩展 v0.4.0](extension/README.md)时，在 EDA 选择「JLCEDA MCP → 连接设置」，输入中控台的配对码并选择「允许连接」。在中控台核对工程名称和 ID，选择「允许本机客户端读取」。**配对和授权均不列图、不读取图纸内容、不切页。** 连接期间，同一 Windows 用户下的 MCP 客户端和终端可以按需查询这个工程的全部原理图页和 PCB。插件不编辑或保存设计。

默认查询当前活动图纸。需要查看其他图纸时，可在「桌面工程」点「读取图纸目录」后指定图纸，也可直接选「整个工程」。点击查询按钮才会读取相应内容。查询其他图纸时，EDA 可能临时切页。插件会尝试恢复原活动页，并保留新打开的标签。在「桌面连接」断开即可撤销授权，其他客户端已经获取的结果无法收回。

扩展可从便携 ZIP 的 `extension/` 目录手动导入。使用 CLI 或文件工程时无需安装插件。升级主程序时请退出旧进程，确认中控台和 MCP 客户端指向同一个新程序。

## 打开 Windows 中控台

在资源管理器中双击默认构建的 `exiaor-jlceda-mcp.exe`，或在终端运行以下命令。界面使用本机 Microsoft Edge WebView2 运行时。页面随程序编译，不需要另外启动网页服务。

```powershell
.\exiaor-jlceda-mcp.exe console
```

| 页面 | 可以做什么 |
|---|---|
| 工作概览 | 检查本机运行状态，按完整工程名读取已打开的桌面工程，回到本次会话用过的工具 |
| 桌面工程 | CLI 模式下选择同名窗口、核对工程和图纸、读取、保存或导出。插件模式下按需列出图纸、按字段检索、评估完整性、汇总器件与网络、跨图核对 |
| 桌面连接 | 手动切换模式、生成一次性配对码、核对当前工程并授权或断开 |
| 图面查看 | 查询活动文档的原生画面或几何视图，按网络、图层和位号筛选几何并准备定位 |
| 文件工程 | 选择本机 `.eprj3` 入口或输入目录路径，查看文档和物料。也可用“构建示例”预览新工程 |
| 工具目录 | 搜索工具，按需查看参数，用表单或 JSON 编辑。读取结果和预览计划只在点击执行后生成 |
| 操作记录 | 按工程查询保存在本机的变更记录，核对指定操作的状态或取消仍可取消的计划 |
| 顶部「任务」 | 查看本窗口排队和处理中的工具调用、各阶段耗时与近期返回结果。可清除已结束的记录，不会重发请求 |
| 客户端接入 | 复制 stdio 配置、运行本机自检 |
| 诊断与反馈 | 查看本机诊断信息、预览并确认发送缺陷反馈 |
| 版本管理 | 核对版本和程序路径、查看占用、退出以便手动更新、检查更新和暂存升级包 |

在「桌面工程」中选择「保存与导出」并执行读取，可以查看当前文档的保存范围。选择图纸、物料或网表格式，核对可能受影响的标签，再点「填写导出表单」。在表单中选择新的输出文件，最后核对参数并确认写出。文件工程可在工具目录直接使用 `file.export`，只读取选择的工程目录。

自检通过表示当前程序能通过标准输入输出连接自己的 `serve` 子进程。请在目标客户端中单独核对配置和连接。中控台不会自动修改客户端配置。最近工具只保留在各自会话中。

写入需要核对目标和完整参数并确认。预览返回可用计划时，可选择“带入写入参数”，再检查目标并确认一次。写入期间请等回执返回再关闭窗口。结果不明确时，先复核实际工程和操作记录，避免重复执行。

文件写出成功后，“查看新工程”会再次读取新目录，确认指纹与写出结果相同才选为当前工程。桌面写入完成后，可用“查看操作回执”复核本机记录。创建或改名图页后请重新读取工程目录。确认换件或保存整个图页前，请核对同页其他待保存修改。

## 构建与检查

使用 Rust 稳定工具链，在仓库根目录运行以下命令。

```powershell
cargo build --locked
cargo run --locked -- --help
cargo run --locked -- --version
cargo run --locked -- check
cargo test --locked
```

默认启用 Windows 中控台。只需终端和 MCP 功能时可使用 `cargo build --locked --no-default-features`。此构建无需 WebView2，保留 `serve` 和独立文件工具。

`--version` 返回程序自身的名称和版本。参数无效时，程序将提示写入标准错误并以退出码 2 结束。

### Windows x64 分发材料

打包者需要已核实的源码提交、Windows x64 MSVC 工具链和 Python 3.11 及以上版本。保留 Cargo 本地依赖源文件，在独立的 PowerShell 7 窗口中从仓库根目录运行以下命令。任一步失败就停止。

```powershell
$env:EXIAOR_SOURCE_REVISION = Read-Host '已核实的完整源码提交（40 位小写十六进制）'
$work = (New-Item -ItemType Directory -Path "target\package-$([guid]::NewGuid().ToString('N'))" -ErrorAction Stop).FullName
cargo fetch --locked --target x86_64-pc-windows-msvc
if ($LASTEXITCODE) { throw '依赖准备失败' }
cargo build --release --frozen --target x86_64-pc-windows-msvc --message-format=json > "$work\build.ndjson"
if ($LASTEXITCODE) { throw '构建失败' }
python -B packaging/notices.py "$work\build.ndjson" "$work\notices"
if ($LASTEXITCODE) { throw '生成依赖声明失败' }
python -B packaging/test_notices.py
```

`$work\notices` 包含本次构建的 `THIRD-PARTY-NOTICES.txt` 和 `THIRD-PARTY-COMPONENTS.json`。原始构建记录含有本机路径，仅供本机核对。独立核实同次构建的程序 SHA-256 后，按[组装发布资产](docs/github-update.md#维护者组装发布资产)生成便携 ZIP、`SHA256SUMS.txt`、四个独立升级文件和与 ZIP 内文件一致的只读扩展附件。打包脚本只在本机组装并读回，不上传或发布。

### 核对本机版本与离线升级包

在「设置 → 版本管理」选择所需操作。

**手动替换文件前**，先核对路径，等任务完成，点击「退出并释放文件」。确认后会断开使用这份程序的空闲 MCP 服务并关闭当前中控台。普通关窗只退出当前中控台。若客户端自动重启服务，请先在该客户端暂停连接。详见[交接与回退](docs/offline-update.md#交接与回退)。

- **本机核对**　点「核对当前程序」或用 `update status` 查看版本和程序摘要，无需联网。
- **在线升级**　点「检查 GitHub 更新」才联网查询。若有更高版本，填写全新目录的绝对路径，点「预览下载」，核对来源、摘要与目录后确认下载。仅暂存并读回四个升级文件。见 [GitHub 在线升级](docs/github-update.md)。
- **离线升级**　使用独立核实的 `update.json` 摘要，通过 `update inspect` 预览、`update stage` 暂存。原程序可用 `update verify` 复核仅含四个升级文件的目录。见[离线升级与交接](docs/offline-update.md)。

暂存不会运行新程序或改动客户端。等任务结束，保留原程序和配置备份，确认新程序自检通过后再切换。需要切回时恢复原程序路径并重载客户端。

## 读取已打开的工程

已在 Windows 桌面版 V4.1.140 的在线窗口验证。离线窗口只做过模拟测试。请先在桌面 EDA 中打开目标工程。以下 PowerShell 7 示例在运行时询问工程名称，通过标准输入传给工具。

```powershell
$projectName = Read-Host '输入已打开的完整工程名'
@{project=$projectName} | ConvertTo-Json -Compress | cargo run --locked -- read editor.info --stdin
```

程序默认使用 Windows 的 `%ProgramFiles%\lceda-pro\lceda-pro.exe`。如安装在其他位置，可将环境变量 `EXIAOR_JLCEDA_CLI` 设为可信的官方客户端可执行文件的绝对路径。

成功时标准输出为一个 JSON 对象。

| 字段 | 含义 |
|---|---|
| `editor_version` | 编辑器环境接口返回的版本 |
| `project` | 当前工程的显示名称 |
| `project_id` | 当前工程的唯一标识 |
| `mode` | 所选窗口的运行模式 |
| `window_id` | 绑定工程名、会话与模式的窗口标识，重开客户端后请重新获取 |

仅使用用户打开的、运行中且非隐藏的窗口，按窗口标题中的工程名精确匹配。已知工程 ID 时可在输入对象中增加 `project_id`。同名时先用 `read editor.windows` 传入完整工程名，按目标选择 `window_id`，再用 `editor.info` 核实工程身份。还可用 `inspect --project <name> [--project-id <id>] [--window-id <id>]` 查询，命令行参数可能出现在进程列表和历史记录中。没有匹配窗口、仍有重名歧义或两次读取不一致时停止，错误写入标准错误，退出码为 1。不会自动打开工程、切换模式、导出文件或保存改动。工程名和 ID 属于本地工程信息，公开分享输出前请移除。

## 直接在终端查找和调用

`find`、`schema`、`read` 和 `write` 每次处理一个请求，使用下方 MCP 章节中的同一套能力 ID、参数和读写规则。连续调用可用 [batch --stdin](docs/terminal-batch.md)，每行一条 JSON，复用最近记录，失败即停。可加 `--progress` 在标准错误实时显示进度，用 `--journal` 选择一个全新的 `.ndjson` 文件。中断后用 `batch status --journal <绝对路径> --task <行号>` 查看该行的已记录状态。进度日志不保存参数和结果，缺少结束记录时不要重放写入。以下示例适用于 PowerShell 7。

```powershell
cargo run --locked -- find "原理图" --channel cli --access read --limit 3
cargo run --locked -- schema schematic.page
cargo run --locked -- schema schematic.preview --kind add_wire
cargo run --locked -- schema pcb.export --kind pick_place_xlsx
'{}' | cargo run --locked -- read server.info --stdin
$projectName = Read-Host '输入已打开的完整工程名'
@{project=$projectName; view='summary'} | ConvertTo-Json -Compress | cargo run --locked -- read schematic.page --stdin
```

- `find` 返回候选摘要，`schema` 只查看一项。两者不连接编辑器。命令行进程退出后没有最近使用列表。
- 单次 `find`、`schema`、`read` 可用 `--output` 将完整结果写入本机绝对路径下的新 JSON 文件，终端只显示摘要。读取 `editor.viewport` 时还可直接指定新 PNG。写入和批处理命令不支持这个选项。文件读取的输出不能放入输入工程、对照工程，也不能占用准备生成的工程目录。
- 复核通过的单次预览文件可经标准输入交给 `plan <写入 ID> --expect-plan <完整计划编号> --stdin`，在本地提取参数。只处理带 `preview_id` 和 `write_id` 的有效预览。此步骤不会连接 EDA 或执行变更，后续写入需独立确认。见[终端预览示例](docs/terminal-batch.md)。
- `read <id>` 和 `write <id>` 分别对应 `eda_read` 和 `eda_write`。只传入示例里的 `args` 对象，使用 `--stdin` 输入 UTF-8 JSON 直到文件结尾，或用 `--json '{}'` 传入内联参数。终端会拒绝同一对象中重复的键，含嵌套对象。私有信息请走标准输入，直接输入的参数会受命令行长度限制，也可能留在历史记录和进程列表里。
- 终端读取输入上限为 1 MiB，写入上限为 2 MiB，给预览补齐的默认值和计划编号留出空间。中控台对完整本机消息使用相同的字节上限。两个入口都会复核规范化后的写入请求体积。若收到 `preview_too_large`，请缩小范围并重新预览。回送大计划时保留全部参数并用紧凑 JSON。两者的输入限制不适用于独立的 MCP 标准输入输出连接。
- 上述命令成功时向标准输出写一行 JSON，失败时向标准错误写一行 JSON。调用失败返回 1，命令或参数格式错误返回 2。有写入回执但无法核实时，标准输出保留完整回执，标准错误返回 `write_unverified`，退出码为 1。请按工程资料保护回执，复查目标后再决定如何处理，切勿自动重试。执行写入前请阅读相应操作的副作用和核验步骤。

桌面调用时，程序通过标准输入把内置脚本与编码过的 JSON 数据送入官方 CLI。子进程的调用参数保留会话标识和超时时间，工程名、图纸内容等请求字段走输入管道。数据编码仅用于传输，编辑器、客户端及具备相应权限的本机进程仍可能接触数据。请使用可信任的可执行文件和客户端。

## 连接 MCP 客户端

[让 AI 协助本机部署](docs/ai-setup.md) 包含固定源码构建、程序摘要核对、真实连接自检，以及通用 JSON、VS Code 和 Codex 配置的预览、应用和回退。PowerShell 脚本默认不写配置。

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

客户端负责启动和关闭进程。直接在终端运行 `serve` 时，程序会等待 MCP 请求。标准输出只传递协议消息。连接、查看能力和读取服务版本不需要启动 EDA。

## 通过 MCP 读取工程

初始工具列表提供查找、单项参数、读取、写入四个入口。首次查询可以按下表执行，已知 ID 和参数时直接调用第三行。示例中的工程名需替换为实际名称。

| 工具 | 参数示例 | 结果 |
|---|---|---|
| `eda_find` | `{"query":"EDA 版本"}` | 返回匹配的能力 ID 和摘要 |
| `eda_schema` | `{"id":"editor.info"}` | 返回所选能力的说明、输入结构和返回字段 |
| `eda_read` | `{"id":"editor.info","args":{"project":"示例电源板"}}` | 通过桌面 CLI 核实工程身份、版本与窗口 |

也可在 `args` 中传入已知的 `project_id`。每次调用都重新核对窗口和工程，ID 不符时返回 `target_mismatch`。工具执行失败时请检查 `isError` 和 `structuredContent` 中的 `code`、`message`。

若 `eda_write` 返回回执但未能核实写入结果，MCP 会标记 `isError:true`，并在 `structuredContent` 中保留回执、`warning` 和错误码 `write_unverified`。操作可能已生效，切勿自动重放。请先核对原目标和回执。读取 `operation.status` 成功时，`state:"unknown"` 仅表示原操作结果未明，查询本身仍然成功。

- 查看 MCP 程序自身的名称、版本、提交标记和构建选项可直接调用 `eda_read`，参数为 `{"id":"server.info"}`。其中 `desktop` 表示是否包含 Windows 中控台，不代表 WebView2 或 EDA 正在运行。
- 用 `eda_find` 查询 `{"recent":true}` 可查看本次连接成功执行的能力，按最近使用时间倒序排列。每个 ID 只保留最近一次成功的操作或格式，失败不替换成功记录。若有 `kind`，可将它与 `id` 一起交给 `eda_schema`。加上查询词时按本次查询选择操作或格式。参数定义按需生成并在进程内复用。
- 最近使用的列表会返回当前连接的 `recent_revision`。翻页时保留相同筛选条件，把它和 `next_offset` 对应的 `offset` 一起传回。顺序或最近成功的动作已改变、服务已重连时，会返回 `stale_recent`。清除标记，从 `offset:0` 重查即可。中控台会提示并回到第一页。省略标记时按当下顺序读取，普通搜索无需标记。
- 近期记录不保存工程、路径、请求内容、计划号或执行结果。重新打开时请核对当前目标并重新提供参数。连接结束后清空。中控台有独立会话，单次终端命令不会跨进程共享近期记录。

已知字段名时，可以直接搜索 `project_id` 查工程身份、`device_id` 查器件、`plan_id` 查本机操作状态。搜索 `place component preview` 可聚焦放置操作，`new project` 可找到创建文件工程的预览和写入。遇到 `wrong_tool`，按消息提示核对读写入口。遇到 `unknown_kind`，请核对当前能力的操作名或格式名，或省略 `kind` 查看这一项的完整参数。

搜索支持用空格分隔多个关键词。可用 `channel` 将结果限定在本机服务（`local`）、桌面 EDA（`cli`）或目录工程（`file`）。可用 `access` 限定 `read` 或 `write`。每项包含调用入口 `tool`、渠道、ID 和摘要，完整参数只在查看具体能力时生成。默认返回 5 项，可设 `limit` 为 1 到 25。将非空的 `next_offset` 传给下次查询的 `offset` 可继续查看。过滤与分页也适用于最近使用列表。

```json
{"query":"工程","channel":"cli","limit":1,"offset":0}
```

### 只查询一个动作的参数

`添加 导线` 可以分别找到桌面和文件工程的接线操作。`PCB add via` 可以找到过孔操作，`pcb.preview add via` 只聚焦该预览。单独搜索 `过孔` 会保留不同用途。`取消计划` 仅用于中止尚未开始的计划，无法撤销已完成的操作。

例如，先用 `eda_find` 查 `{"query":"画导线","channel":"cli","access":"read"}`。当一项能力有多个操作且搜索词明确时，结果会包含该动作的 `kind`。把返回的 `id` 与 `kind` 一起交给 `eda_schema`。

```json
{"id":"schematic.preview","kind":"add_wire"}
```

返回的参数定义保留工程、图页、保存选项和 `change.kind="drawing"`，`change.edit` 仅展开 `add_wire`。查询 `schematic.apply` 时还会保留预览返回的 `request` 和 `plan_id`。查询参数 `kind` 只控制说明范围，执行时仍按 `inputSchema` 给出完整的 `args`。省略它可查看该能力的全部参数。查询说明不会执行操作或改变最近使用记录。

### 按导出格式查参数

`pcb.export`、`schematic.export`、`file.export` 和 `schematic.report` 可按格式查询，无需枚举全部工具。以 PCB 贴片坐标工作簿为例，用 `eda_find` 查 `{"query":"pick_place_xlsx"}`。匹配项中的 `"selector":"format"` 表示 `kind` 对应实际的 `format` 值。只把 `id` 和 `kind` 传给 `eda_schema`。

```json
{"id":"pcb.export","kind":"pick_place_xlsx"}
```

返回的说明也带有 `"selector":"format"`，只将 `format` 的候选值缩小到这一项，保留目标、输出路径、适用的保存确认和其他约束。实际导出时用 `eda_write`，在 `args` 中填 `"format":"pick_place_xlsx"` 及其余必需参数，不传 `kind` 或 `selector`。此格式按 mm 请求，工作簿结构校验不能证明坐标单位或原点。

同理，查询原理图 PDF 可直接向 `eda_schema` 传 `{"id":"schematic.export","kind":"pdf"}`。实际导出可能保存待处理的编辑，须先核对 `editor.save_scope` 并确认受影响的标签，再将 `scope_id` 作为 `args.confirmed_scope` 与 `args.format="pdf"` 一起提交。

## 独立读取 .eprj3 目录工程

`file` 渠道可在未安装 EDA 的环境直接使用。指定目录工程的唯一 `.eprj3` 入口文件或其所在目录，使用本机绝对路径。不会连接桌面、打开工程窗口或修改源文件。桌面 CLI 的操作无需经过文件渠道。

以下为两次独立的 `eda_read` 调用。可通过 `eda_find` 搜索「文件工程」并限定 `channel: "file"`。

```json
{"id":"file.inspect","args":{"path":"<absolute-path>/example.eprj3","view":"documents","doc_type":"SCH_PAGE"}}
```

```json
{"id":"file.records","args":{"path":"<absolute-path>/example.eprj3","document_id":"<page-id>","record_type":"COMPONENT","limit":10}}
```

- 用 [交付清单](docs/file-manifest.md) 的 `file.manifest` 将文件名、字节数和摘要写入工程外的新文件。独立保留回执中的清单摘要，搬移后用 `file.verify` 查缺失、新增或变化的文件。存在未识别项时不判定整份通过。
- 用 [需求核对](docs/file-requirements.md) 的 `file.requirements` 按图页和位号检查物料属性或指定针脚的同页端点证据。每次可列 1 至 100 项，分页返回明细，汇总包含全部要求。
- `file.inspect` 默认按文档列出来源、标题、有效记录数、冲突和删除状态。索引声明选 `view: "profile"`，已识别文件及其原始字节摘要选 `view: "files"`。索引声明和实际日志可分别核对。
- 入口索引、记录头和正文中的 JSON 对象必须使用唯一字段名。发现重复字段会停止读取，避免误判文档身份、锁定状态和删除标记。
- `file.records` 默认返回有效记录。相同文档、类型和 ID 保留最高 `ticket`，同票且客户端信息齐全时优先较小的 `client`。仍有不同内容则标记冲突。删除标记、冲突、过期记录和文档头可用 `history: true` 查询。可按 `record_id` 或 `parent_id` 精确筛选。数字和文本 ID 分开处理。
- 超过 16 KiB 的记录数据默认只返回大小和紧凑 JSON 摘要。要查看完整内容，指定 `document_id`、`limit: 1` 和 `include_large_data: true`。用 `offset` 选择具体行。
- 文件视图覆盖索引、`sch/<name>/` 下的 `.esch2`、`.ecfg`、`.evar`，以及 `pcb/*.epcb2` 和 `panel/*.epan2`。按 UTF-8 读取。需要单一入口，不跟随链接或 Windows 重解析点。限制为 8192 个扫描条目、合计 64 MiB 已识别文件和 25 万条日志。
- `project.sha256` 汇总已识别文件的相对路径和摘要，未处理的目录项见 `ignored_entries`。翻页时指纹变化请重新查询。这里检查文件记录，未验证桌面端导入或电气正确性。

格式依据 [EasyEDA 目录工程说明](https://github.com/easyeda/easyeda-eprj3-format) 和 [官方记录格式](https://github.com/easyeda/easyeda-api-skill/blob/main/format/index.md)。

### 对照文件中的物料、网络和变更

以下操作均属 `eda_read` 的 `file` 渠道。每次调用重新读取文件，分页明细限制为 1 到 100 条，汇总不受筛选影响。

```json
{"id":"file.review","args":{"path":"<absolute-path>/example.eprj3","view":"materials","designator":"R1"}}
```

`view` 可选 `pages`、`components`（默认，包括图框、标志）、`attributes`、`materials`、`nets`、`duplicates`、`references`。物料视图逐个列出元件及属性来源，显式属性优先于器件模板。引用视图核对索引、图页和已有文档的对应关系。未决记录、无法识别的对象 ID 和歧义需结合摘要及原始记录复查。重复位号可能属于多单元器件。同名线网不等同于跨页导通，也未核对变体或 BOM 资格。

```json
{"id":"file.diff","args":{"path":"<absolute-path>/before","other_path":"<absolute-path>/after","view":"records"}}
{"id":"file.diff","args":{"path":"<absolute-path>/before","other_path":"<absolute-path>/after","view":"revisions"}}
```

以第一份为修改前，第二份为修改后。默认比较有效记录 JSON，同值的历史更新不计为内容差异。`documents` 看文档归属和位置，`profile` 看索引声明，`files` 看实际文件字节摘要，`conflicts` 查看任一侧仍有争议的键。不会换算单位或检查忽略的外部文件。

### 查看目录工程中的 PCB

用 `eda_read` 调用 `file.board`。指定 `path` 后，默认 `boards` 视图列出 PCB 文档。按 `document_id` 选定一个 PCB，同一工程的不同 PCB 分别统计同名网络。

```json
{"id":"file.board","args":{"path":"<absolute-project-dir>","document_id":"<pcb-document-id>","view":"tracks","layer_id":1,"net":"GND"}}
```

- `layers` 分列图层声明和物理层叠，`outlines` 区分板框声明、显式板框及板框层候选。坐标与长度用 mil，角度为逆时针度数，`thickness_raw` 的单位是 0.1 mm。
- `components` 核对放置与引用。用 `nets`、`tracks`、`pads`、`vias` 和 `mappings` 追踪网名和明确的映射。`pads` 只统计板级焊盘，封装内部焊盘通过 `file.library` 查局部坐标。
- 在 `components` 视图中，`model_evidence` 分列板上实例与内嵌器件的模型声明及来源。`reference_comparison` 只比较两个明确的短标识。单侧缺失、来源冲突或字段不适用时返回 `unavailable`。`nine_numbers` 仅表示九个有限数值。此视图不读取外部模型，也不推断最终生效的变换、实际几何或装配情况。
  板级焊盘的 `number_status` 区分 `present`、`missing` 和 `invalid`。映射按同一器件、封装及局部原语 ID 核对，整数 `1` 可匹配文本 `"1"`。映射保留原始字符串，`"01"` 和 `" 1 "` 不等于 `"1"`。浮点值不能作为精确的板级焊盘编号。
- `issues` 和 `unknown` 分别列出问题和未解释的记录。路径只给出有限长度的预览。不能用这些记录证明板框闭合、网络连通、间距合格或可制造。

### 在新副本中修订 PCB 记录

同一目录中有多条板级记录要修改时，用 [多板批量修订](docs/file-board-batch.md) 的 `file.board_batch_preview` 和 `file.board_batch_apply`。一次可以核对同一工程中 1～32 项线宽、普通过孔尺寸或独立丝印，保留原件并写出一份新目录。

先用 `file.board` 定位 PCB 文档，用 `file.records` 核对图元 ID、类型和原值。文件渠道不会打开编辑器。将下例交给 `eda_read` 进行预览。

```json
{"id":"file.board_preview","args":{"path":"<absolute-project-dir>","output_dir":"<new-absolute-directory>","document_id":"<pcb-document-id>","record_id":"track1","change":{"kind":"line_width","layer_id":1,"net":"SIG","old_width_mil":6,"new_width_mil":8.25}}}
```

- `line_width` 处理指定信号铜层和网络的直线。尺寸为 mil，与画布显示单位无关。
- `via_size` 修订指定网络的普通过孔。给出 `net`、`old_diameter_mil`、`old_hole_mil`、`new_diameter_mil` 和 `new_hole_mil`，外径必须大于孔径。
- `silk_text` 需要 `layer_id`（顶层 3、底层 4）、`old_text` 和 `new_text`。仅支持内置字体的单行丝印文字。

核对 `change.before` 和 `change.after` 后，在十分钟内将原样的 `request` 与 `plan_id` 交给 `eda_write` 的 `file.board_apply`。输出必须是源目录以外的新目录。一次只追加一条图元修订，保留历史，写完重新读取并检查源快照。中断可能留下不完整的目录。

目标必须明确解锁、未分组且能证实独立归属。同一目标、同一票号的重复记录要核对头部，无法排除复合标识中的归属或引用时停止修订。调整过孔时，当前板上有内层物理或图形记录的相应铜层需要有可核实的图层声明。普通双层板无需声明未使用的内层。

记录冲突、存在未识别文件、无法核实的图层和封装引用都会阻止修订。不重布线、不重铺铜，也不核验丝印渲染、净距、电气连接或制造结果。

### 导出目录工程的物料明细与连接资料

用 `eda_write` 调用 `file.export`。选择 `project` 时按图页分别处理。选择 `page` 时必须用 `file.inspect` 中有效的原理图页 UUID 指定 `document_id`。路径为绝对路径，目标文件须位于源目录以外的现有目录中，不能覆盖已有文件。

```json
{"id":"file.export","args":{"path":"<absolute-project-dir>","scope":"project","format":"materials_csv","output":"<absolute-output-dir>/parts.csv"}}
```

```json
{"id":"file.export","args":{"path":"<absolute-project-dir>","scope":"page","document_id":"<page-id>","format":"connections_json","output":"<absolute-output-dir>/connections.json"}}
```

- CSV 为带 BOM 的 UTF-8 文本。每行是一个可识别的放置记录，含原文件、行号和各字段的来源。位号只取实例值。对无法保留的图页标识、器件标识和源文件名，导出返回 `unsafe_csv_identity`。请检查物料字段状态与缺失、歧义和省略计数。公式样式的文本和原本以单引号开头的单元格都增加一个前导单引号，两类计数分别见 `coverage.formula_protected_cells` 和 `coverage.escaped_apostrophe_cells`。用 CSV 解析器读取文本后，若以单引号开头，移除且仅移除一个即可还原。还原值作为普通文本处理。图框、标志也可能计入，不能据此确定采购数量或装配资格。
- JSON 给出页内端点分组、线段、引脚、接触和疑点。原理图坐标以 10 mil 为单位，同名或交叉不直接合并。未推断跨页电气连接。无法处理坐标轴的图页列为 `unsupported_sheet_axis` 并从几何分析中排除。空白且坐标可用的图页仍计入范围。若没有可处理的图页，返回 `page_unavailable`，不生成文件。
- 查看 `selected_pages`、`omitted_pages` 和 `coverage.omitted_pages_by_reason` 确认范围。没有有效页时拒绝导出。写出前复核源快照，写出后读取文件并核对 SHA-256。单份上限为 32 MiB。

### 查看内嵌器件库

`file.library` 仅查看本机目录中的器件、符号和封装文档，接受与 `file.inspect` 相同的绝对路径。示例查指定封装上编号为 `01` 的焊盘。

```json
{"id":"file.library","args":{"path":"<absolute-project-path>","view":"pads","document_id":"<footprint-id>","number":"01"}}
```

- 默认 `devices` 核对器件的符号和封装引用，将符号各单元合在一起比较引脚与焊盘编号。比较保留前导零，列出单边编号、重号和空号。缺文档、无端子或存在歧义时请看 `comparison_status`，空的比较结果不代表完全匹配。
- `footprint.unnumbered` 单列未编号的焊盘。缺少 `num`、值为 `null` 或空白时，不妨碍核对同一封装中有编号的焊盘。全部未编号时显示 `no_numbered_pads`。无法辨认的编号会产生 `uncertain_numbers`，需要检查原始记录。
- `symbols`、`footprints` 列出文档与端子摘要。`pins` 和 `pads` 可按所属 `document_id`、编号 `number` 筛选。局部引脚坐标单位为 10 mil，焊盘坐标及名义尺寸单位为 mil，角度单位为度。
- `attributes` 查看器件元数据和来源位置，`models` 查看显式的模型引用及变换字段。`nine_numbers` 仅表示读到九个有限数值。没有下载或加载模型，也没有核对装配位置。
- 模型视图的 `raw_parameters` 按存储顺序列出九个数。前三项中非正值的位置列在 `nonpositive_size_slots`，位置从 1 开始。两份声明都可解析时，`file.compare_library` 在 `changes` 中列出变化位置及前后数值。中控台可直接查看。参数名仅作字段标签，轴顺序、混合旋转、实际单位及装配仍需在宿主中独立验证。

### 比较两个内嵌器件

从两份目录工程的 `file.library` 中分别取得器件 UUID。使用 `eda_read` 调用 `file.compare_library`，也可以在同一目录中选择不同器件。

```json
{"id":"file.compare_library","args":{"path":"<before-directory>","device_id":"<before-device>","other_path":"<after-directory>","other_device_id":"<after-device>","view":"pads","number":"01"}}
```

- `numbers`、`pins`、`pads` 支持按编号筛选。只去掉首尾空白，保留前导零。跨符号单元一起计数，重复编号不强行配对。符号引脚以 10 mil 计，封装焊盘以 mil 计。坐标字段或方向无法对齐时查看 `unknown_fields`。
- `issues` 以 `unnumbered_pad` 标出未编号焊盘。编号格式损坏或文档缺失时，`numbers` 中无法核实的 `counts_changed` 为 `null`。中控台保留编号的前导零，并提示哪些字段无法对比。
- `before.symbol.canvas_axis` 和 `after.symbol.canvas_axis` 标记符号画布的纵轴方向。未声明时按向上比较。画布与引脚声明冲突、方向未知或两侧坐标系不同，位置和角度不作直接比较。两侧均向下时只核对原始存储字段。
- `attributes`、`models` 和 `issues` 查看属性、模型引用和数据缺口。模型九参数按文件字段比较，矩阵不展开。不会加载模型或核验板上朝向、实际网格及装配。选择字段相同也不能证明可直接替换。

### 核对图页中导线的端点和针号

用 `eda_read` 调用 `file.connections`。传入已有目录或其入口文件的绝对路径。可指定 `document_id` 只查一页。每次返回所选页的汇总和一个视图的分页明细。

```json
{"id":"file.connections","args":{"path":"<absolute-project-dir>","view":"pins","designator":"J1","limit":10}}
```

- 默认 `nets` 返回各图页内的几何分组。用 `segments` 查看原始线段、位置和文件行号，用 `pins` 对照针号、焊盘编号、页面位置和端点。三种视图都支持按无歧义的 `net` 精确过滤。
- 只按同一页完全重合的导线端点分组。坐标单位为 10 mil，最多三位小数。未标轴向的本地记录按 Y 向上解释。显式向下或未知方向会跳过对应页或符号的几何推断，在 `issues` 中列明。引脚先按 90° 的整数倍逆时针旋转，再按镜像标记绕 Y 轴反射，最后平移。
- `contacts` 列出端点重合、交叉、重叠和内部碰接等观察。`issues` 列出引用缺失、歧义及不支持的几何。内部碰接、同名网络和跨页引用不会自动连接，不能据此判定电气连通。

### 把文件变更写入新副本

核对副本时，用 [字段对照](docs/file-diff.md) 的 `file.diff` 和 `view="revisions"` 查看图页标题、页序、属性、导线、板级走线、过孔与文字的前后值。续页带回两份快照摘要。部分字段会被省略，公开材料前仍须检查图纸文字和相对路径。

多张图页一起修改时，用 [批量修订](docs/file-batch.md) 的 `file.batch_preview` 和 `file.batch_apply`。一份清单最多包含 32 项文字、属性、单段导线、图页改名或整组页序修订。用 `rename_page` 一起更新副本索引、图页标题和 `.esch2` 文件名，图页 UUID 保持不变。所有目标都按同一份原工程指定，写出后再按预览摘要核对最终副本。

用 `eda_read` 调用 `file.preview`。这个入口只替换原理图页上现有、未锁定的 `TEXT` 或 `ATTR` 的字符串 `value`。先用 `file.records` 确认原语 ID、原值和属性键。

```json
{
  "id": "file.preview",
  "args": {
    "path": "<absolute-path>/example.eprj3",
    "output_dir": "<absolute-path>/edited",
    "document_id": "<page-id>",
    "record_type": "TEXT",
    "record_id": "<text-id>",
    "old_value": "输入",
    "new_value": "电源输入"
  }
}
```

- 修改 `ATTR` 时还需准确给出 `attribute_key`。核对 `change` 中的文件、行号、新旧值和父级。锁定、分组或归属有歧义时不修订属性。禁止直接替换 `Device`、`Symbol`、`Footprint` 库引用。
- `Designator` 须归属一个组件，新位号不能与同页另一组件重复。`NET` 须归属一根导线，其线段必须能完整解析到一个同名端点组。两种属性都使用 1 至 512 个 UTF-8 字节，不含首尾空白或控制字符。需要核对单段导线改名对引脚的影响时，使用 `file.wiring_preview`。
- 预览有效期十分钟。用 `eda_write` 调用 `file.apply`，将预览的 `request` 和 `plan_id` 原样作为 `args`。仅写入指定的新目录，不改动源工程。新目录的上级必须存在，新目录与源目录不能相互嵌套。
- 写出追加新修订，保留历史和未知字段。源有未处理目录项、冲突或目标页分散在多份文件中时停止。目标已存在时拒绝覆盖。
- 先创建目录，最后写入入口，再从磁盘复核文件及目标记录。整个目录的生成过程不是原子操作。发生中断或返回 `output_unverified` 时须保留现场，先核对目录再决定如何处理。可用 `file.diff` 对照两份工程。成功只表示文件复核通过。

### 给现有目录工程接线

在中控台的文件图页选「查看引脚」或「预览接线」。在引脚行点「作为接线起点」可带入图页整数坐标，在符合条件的单段导线行可带入改名或移除预览。切换接线操作时保留来源、图页和已有来源指纹，须重新填写目标目录和操作参数。查看新副本遇到读取失败，重试仍会核对写出指纹。指纹不符请先核实目录是否被修改。

从结果行进入会带入 `expected_source_sha256`。也可以自行填写 `file.connections` 返回的 `project.sha256`（64 位小写十六进制）。预览和写出都核对整个来源工程。若返回 `stale_source`，重新读取并核对目标。此字段可省略。

线段的 `net` 来自端点组，可能由相邻导线提供。`direct_net` 仅在可核实该条导线的直接 NET 属性时给出。缺失或重复的属性、标识冲突、锁定、分组或不完整几何都可能使其为空。`wire_segment_count` 是图页内该条导线的线段数。入口仅提供草稿，预览还要核验完整的编辑条件。

先读取 `file.connections` 的 `pins` 和 `segments`，按图页确认端点、`wire_id` 和网络名。再用 `eda_read` 调用 `file.wiring_preview`，选择一个不存在的新目录。以下操作会在起点放置可见网名。坐标为 10 mil 的整数倍，Y 轴向上。

```json
{"id":"file.wiring_preview","args":{"path":"<absolute-project-dir>","output_dir":"<new-dir>","document_id":"<page-id>","change":{"kind":"add_wire","start":[80,180],"end":[200,180],"net":"INPUT_SIG"}}}
```

如需改名或删除，把 `change` 替换为以下一项。改名只改所选导线直接附属的 `NET` 属性，删除会追加该导线、线段和属性的删除记录。

```json
{"kind":"rename_wire","wire_id":"<wire-id>","old_net":"INPUT_SIG","new_net":"DATA_IN"}
```

```json
{"kind":"remove_wire","wire_id":"<wire-id>","old_net":"DATA_IN"}
```

- 核对 `change.document_id`、`change.kind` 和 `connections` 的前后分组。按图页、实例、引脚三个标识共同追踪变化。`changed_pin_count` 为总数，`pin_sample_limit` 为样本上限（20 个），`truncated` 表示引脚样本是否截断。组内 `wire_sample_truncated` 标明导线样本是否截断。确认后十分钟内用 `eda_write` 调用 `file.wiring`，原样传入 `request` 和 `plan_id`。
- 只处理一个文件末尾的有效原理图页，每次一条直线段和一个直属网名。原有对象需未锁定且不在组内。目标线段交叉、端点落在线段内部、几何歧义、目标不符或工程有无法保留的文件时停止。
- 副本保留历史，写入后从磁盘重读受影响页的连接。源工程不会被修改。写入失败可能留下不完整的新目录。端点核对无法证明跨页网络或原生电气结果。

### 创建最小原理图工程

用 `eda_read` 调用 `file.create_preview`，得到预览、入口名、图页和原语标识。指定一个不存在的新绝对目录，最后一级名称用作工程名。方案名和图页标题用于文件名。

新建导线的网名使用 1 至 512 个 UTF-8 字节，无首尾空白或控制字符。同一张图页上共享精确端点的导线须使用同一网名。不同页的同一坐标和只经过线段内部的交点不参与该判断。新建自定义器件的位号由英文字母和随后的数字组成，最多 512 字节。

```json
{
  "id": "file.create_preview",
  "args": {
    "output_dir": "<absolute-path>/Sample",
    "schematic": "信号",
    "pages": [
      {"title":"P1","texts":[{"x":20,"y":30,"value":"输入"}],"wires":[{"start":[20,10],"end":[140,10],"net":"VCC"}]},
      {"title":"P2"}
    ]
  }
}
```

核对后用 `eda_write` 调用 `file.create`，原样传入 `request` 和 `plan_id`。写出一个逻辑板、一份原理图和指定顺序的图页。位置为整数，单位 10 mil，Y 轴向上。单段导线在起点标注网络名。ID 由名称、种类及位置序号确定，仅保证工程内唯一，不适合作为跨项目身份。预览有效期十分钟。

创建过程不填个人身份，未生成 PCB、器件库或图框。写后从磁盘核对索引、层级、坐标、文本、导线和网络属性。未在桌面 EDA 验证导入，不能据此判定电气连通或可装配。目录写入和中断处理与修改副本相同。

### 一起创建本地器件与图页

要在新目录工程中放置一款自定义器件，用 `eda_read` 调用 `file.design_preview`。把完整的 `file.create_preview` 参数放在 `project` 中，`page` 必须是其中的一个图页标题。例如以下参数创建两引脚符号和两个矩形贴片焊盘。

```json
{
  "project":{"output_dir":"<new-directory>","schematic":"接口板","pages":[
    {"title":"接口页","wires":[{"start":[320,180],"end":[400,180],"net":"SIG"}]},
    {"title":"扩展页"}
  ]},
  "page":"接口页","name":"信号对","designator":"J1","value":"TEST-A",
  "x":260,"y":180,"body_width":80,"body_height":40,"pin_length":20,
  "additional_instances":[
    {"page":"接口页","designator":"J2","value":"TEST-B","x":460,"y":180},
    {"page":"扩展页","designator":"J3","value":"TEST-A","x":260,"y":180}
  ],
  "terminals":[
    {"number":"01","name":"IN","side":"left","pin_y":0,"pad_x":-50,"pad_y":0,"pad_width":32,"pad_height":45},
    {"number":"02","name":"OUT","side":"right","pin_y":0,"pad_x":50,"pad_y":0,"pad_width":32,"pad_height":45}
  ]
}
```

- 符号中心 `x`、`y`、矩形宽高、引脚长度和相对中心的 `pin_y` 均用整数，单位为 10 mil。宽高为正偶数。引脚水平向外延伸，上下界内的同侧位置不能重复。
- 封装以自身原点为基准，`pad_x`、`pad_y` 为焊盘中心，位置和大小均用整数 mil。顶层焊盘不能交叠或接触。端子数量为 1～1024，编号在此器件内唯一。同一条记录中的引脚和焊盘共用编号。
- 中控台预览与写出表格按图页展示实例的中心和姿态，并分别列出首件引脚的符号局部坐标、图页坐标和封装焊盘局部坐标。接线预览列出目标网名和受影响的引脚样本，写出后可按目录及 SHA-256 核对结果。表格无法核实时保留原始 JSON。
- 核实返回的 `terminals`、引脚页内坐标和各项 ID 后，十分钟内把原样的 `request` 和 `plan_id` 交给 `eda_write` 调用 `file.design`。写出后从磁盘核对编号、几何及文档引用。用 `file.library` 和 `file.review` 复查。要在新副本中替换实例的值，可用 `value_attribute_id` 指定 `Value` 属性。
- 首件和每项追加实例都可单独指定 `rotation` 和 `mirror`，省略时各自默认为 `0` 和 `false`。以 Y 轴向上为准，先绕原点逆时针旋转 0、90、180 或 270 度，再按需左右镜像（局部 X 取反），最后平移至该实例的中心。例如局部引脚 `[-60,7]` 旋转 90 度并镜像，中心在 `[100,200]` 时，页内坐标为 `[107,140]`。封装局部坐标保持原值。
- 上例创建一个共享器件模板，在两个图页中放置三个实例。每个实例可填独立的值，模板的默认值和位号前缀取自首件。只放一件时省略 `additional_instances`。位号全工程唯一，同页中心不能重合。引脚名和编号各不超过 512 个 UTF-8 字节。
- `instances` 按输入顺序列出首件及追加实例。顶层实例 ID、`terminals` 的 `page_x` 和 `page_y` 只对应首件。可在 `file.connections` 的 `pins` 视图按位号核对其他实例。示例中的 SIG 从 J1 的 02 脚接到 J2 的 01 脚，J3 在另一个图页。连接审查受几何比较和结果规模限制，大型工程可按图页查询。
- 仅生成工程内的单单元符号和顶层贴片封装。逐件回读位置、旋转和镜像，不检查轮廓及文字遮挡。没有 PCB 摆放、模型或电气连通保证，未核验编辑器导入。不会写入个人库或系统库。

### 运行双页接线示例

在 Windows 的 PowerShell 7 中从源码仓库根目录运行以下示例。便携包内的脚本在程序旁边，命令中的脚本路径改成 `.\eprj-roundtrip.ps1` 即可。

```powershell
$target = Join-Path $env:TEMP ('Wire-' + [guid]::NewGuid().ToString('N'))
.\examples\eprj-roundtrip.ps1 -OutputDir $target
```

提供尚不存在的本机绝对路径，父目录须存在。可用 `-Executable` 指定程序。脚本使用共享模板，逐件旋转和镜像，按图页核验六个引脚。三个独立目录 `design`、`wired` 和 `renamed` 分别保留原工程、加线副本和改名副本。最后导出 `parts.csv` 与 `connections.json` 并核对文件指纹。所有写入逐次确认，取消后不删除已有结果。仅在明确允许全部步骤时使用 `-ConfirmWrites`。

## 工程目录与图页定位

使用 `eda_find` 搜索「图页列表」。以下示例通过 `eda_read` 列出指定工程里的原理图页。

```json
{"id":"project.documents","args":{"project":"示例电源板","kind":"page","limit":10}}
```

- `kind` 可选 `board`、`schematic`、`page`、`pcb`，省略时查询全部类型。名称 `name` 按不区分大小写的子串匹配，`id` 和 `parent_id` 精确匹配。图页名可重复，应使用 ID 定位。
- `items` 包含类型、ID、名称和父级 ID。图页的父级是原理图，原理图和 PCB 的父级是板。没有唯一对应的板时父级为空。每次默认返回 20 行，`limit` 为 1 到 100。保持过滤条件不变，将 `next_offset` 传给下一次的 `offset`，为空即读完。续查时建议把首批的 `snapshot_id` 原样带入 `expected_snapshot`。窗口、活动文档、目录顺序或筛选条件变化时将返回 `directory_changed`，此时从头查询。目录快照不证明图纸内容没有变化。
- 图页的 `page_number` 和 `schematic_page_count` 表示该页在所属原理图中的位置与该原理图的总页数。位置从 1 开始，使用编辑器返回的实际顺序。
- `total` 为匹配数。`editor`、整个工程的 `counts` 及当前图页或 PCB 的 `active` 不受筛选影响。没有匹配的活动文档时 `active` 为空。该操作不打开或切换标签，不读取图纸内容。

### 在当前原理图中新增、重命名或排序图页

从中控台的「桌面工程」可以[新建同级图页、改名和调整页序](docs/document-structure.md#在当前原理图里安排图页)。调整草稿后再带入预览。

用 MCP 时，先从 `project.documents` 取得工程、原理图和当前页 ID。用 `eda_read` 调用 `project.page_preview`，新增或改名时提供 `name`，调序时提供完整的 `page_ids`。预览绑定活动页内容和图页清单，分别给出当前原理图与全工程的页数。

```json
{
  "id": "project.page_preview",
  "args": {
    "project": "示例电源板",
    "project_id": "<project-id>",
    "schematic_id": "<parent-schematic-id>",
    "page_id": "<active-page-id>",
    "kind": "add_page",
    "name": "电源输入"
  }
}
```

核对完预览后，用 `eda_write` 调用 `project.page_apply`，只传入原样的 `request` 和 `plan_id`。计划十分钟内有效，使用一次。名称在同一父原理图内必须唯一。

- `add_page` 立即改变工程树，按宿主行为打开新的图页标签。创建与命名为独立步骤。命名或读回失败时可能已经新增一页。请用 `operation.status` 核对 `target_page_id`，对照 `project.documents` 中的实际名称和父级，避免再次创建。
- `rename_page` 仅重命名当前图页，保留页面 ID 和父级。
- `reorder_pages` 省略 `name`，在 `page_ids` 中依目标顺序列出当前原理图全部图页 ID，包含活动页。接受 2～256 个不同 ID，预览中的 `previous_order` 是原顺序。执行按宿主原始图页对象重新排序并读回。顺序只涉及同一原理图。
- 三种操作均不调用当前图纸的保存接口。备份只覆盖操作前的活动页。

## 当前原理图页

用 `eda_read` 调用 `schematic.page`。仅查询目标工程当前激活的原理图页，默认返回摘要。可额外指定 `project_id` 和 `page_id`，不匹配时拒绝读取。不会自行切页、修改或保存图纸。

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"components","designator":"R1"}}
```

| `view` | 行内容与筛选 |
|---|---|
| `summary` | 返回一行计数。器件对象总数包含网络标志和图框，实际器件见 `parts` |
| `components` | 按 `designator` 或原语 `id` 精确筛选。包含坐标、角度、型号和封装等宿主提供的字段。`properties: true` 加入自定义属性 |
| `pins` | 需要 `component_id`，取自器件行的 `id`。返回引脚号、名、位置与禁连标记，可按引脚 `id` 筛选 |
| `wires` | 导线原语和宿主原始坐标数组，按 `id` 或 `net` 筛选 |
| `nets` | 当前页导线上非空的网络名和对应导线对象数，可按 `net` 筛选。不能据此判断引脚连通性 |
| `graphics` | 矩形、圆、多边形及三点圆弧的 ID、几何及矩形绑定页，可按 `id` 筛选 |
| `texts` / `selection` | 文本对象或当前选中的原语 ID，可按 `id` 筛选 |
| `annotations` / `no_connect` / `net_markers` | 属性标注、引脚禁连及网络标记，详见[按对象读取](docs/schematic-workflows.md) |
| `bbox` / `placement` | 查询对象范围与当前页的摆放信息，留意覆盖情况 |

坐标单位为 10 mil，角度为度。分页与工程目录一致。多页工程中不要将活动页计数当成整份原理图的汇总。

### 跨页查接口和器件归属

要查某个位号或网络出现在哪些页，用 [跨页原理图索引](docs/schematic-index.md) 的 `schematic.index`。提供当前 `page_id` 和父图 `schematic_id`，先看 `pages` 的逐页覆盖，再用 `parts`、`pins`、`nets`、`wires` 或 `markers` 缩小范围。它不会切换标签；跨页同名仍需结合原生网表判断。

调用 `schematic.interfaces`，按当前工程、当前原理图页及其父原理图限定范围。此查询不打开其他标签。示例逐页查找一个位号。

```json
{"id":"schematic.interfaces","args":{"project":"示例电源板","project_id":"<project-id>","page_id":"<page-id>","view":"source","designator":"R12"}}
```

| 视图 | 结果和范围 |
|---|---|
| `pages` | 父原理图下的图页清单，可用 `target_page` 精确匹配名称。列出图页不代表该页已加载 |
| `summary`、`parts`、`markers` | 编辑器已经加载的图页中的数量、普通器件、端口与网络标志。批量结果不能逐行确认所有图页的归属 |
| `net_names`、`designators`、`aliases` | 按网络名、位号或器件 Unique ID 分组。用 `repeated_only: true` 仅查重复组。同名不证明电气相连，同位号可能是不同分部 |
| `source` | 用一个准确的 `id` 或 `designator` 逐页查原生源记录，可加 `target_page` 限定图页。只给 `target_page` 时，按已加载普通器件的原语 ID 分页查询这个图页 |
| `source_pins`、`source_properties` | 同时给出 `target_page` 和单个选择器，分页读取引脚或属性。坐标单位为 10 mil |

`no_source_match` 和 `source_unavailable` 分别表示未找到、无法查询。源记录可能异步变化。用 `loaded_correlation` 查看与已加载实例的身份、位置是否一致。端口只匹配位置时，不能据此确认网络名和持久化状态。

## 当前页几何核对

`eda_read` 可以从当前页的正交导线和实际器件引脚查找接触、交叉、重叠、标记禁连和未碰到导线的引脚。下例检查是否有导线端点或引脚偏离以原点为基准、步长 50 mil 的网格。

```json
{"id":"schematic.audit","args":{"project":"示例电源板","issue":"off_grid","grid":5,"limit":10}}
```

- 可按 `issue`、原语 `id`、导线上报告的 `net` 筛选。省略 `grid` 时不检查网格。网格步长单位为 10 mil。分页明细受筛选影响，`summary` 仍统计整页。
- 一组 `x1,y1,x2,y2` 表示一段独立导线，段号从 0 开始。同一导线上的相邻段也会产生接触记录。非正交和零长段单列，不参与接触判断。按准确坐标比较，没有容差。
- 采集前后核对活动图页和页源，再把器件与导线的标识、位置和线段逐项对照。源中明确声明的网名必须与实时列表一致。重复 ID、图元遗漏、无法区分的几何或内容变化会中止检查。先核实当前图页，再重新读取。
- 引脚 ID 只在所属器件内比较。当前页源不能独立证明每个器件的完整引脚数。`pin_without_wire` 只说明这个引脚在有效几何中未遇到导线，仍须核对器件引脚、端口与网表。
- 结果是几何观察，未读取交点的结点状态。不同网络名的线段相交不直接判为短路。可以再查原生网表和 DRC。超过 2000 个器件、5 万个线段与引脚合计或 10 万条观察时返回 `audit_size`，不返回部分结论。

## 原生网表、物料与规则检查

`schematic.netlist` 读取桌面 EDA 在当前原理图上下文生成的原生网表，范围可能跨页。关闭「转 PCB」的器件可能不在原生网表内，几何接触仍可见。请结合当前页的 `pcb` 标志和实际引脚判断。可用 `page_id` 校验活动页。下列示例均为 `eda_read` 参数。

```json
{"id":"schematic.netlist","args":{"project":"示例电源板","view":"pins","net":"GND"}}
```

| `view` | 内容 |
|---|---|
| `summary` | 默认返回一行汇总，包含器件、引脚、明确空网名引脚、网络、物料和待核对项数量。每个视图的 `pin_coverage` 均按整份网表统计可见范围、缺失引脚表、缺号及未知网名 |
| `components` | 按原生网表列出器件与物料属性，可按位号 `designator` 筛选 |
| `pins` | 器件、位号、引脚号、名称和宿主网络。区分未知网名 `null` 和明确的空网名 `""`，可按 `designator`、`net` 精确筛选 |
| `nets` | 非空网络名及对应引脚数，可按 `net` 精确筛选 |
| `bom` | 仅汇总原生 BOM 标志为 `yes` 的器件。按制造商及其料号、供应商及其料号和封装分组，缺少有效识别信息时按器件 ID 分开 |
| `findings` | 列出缺失或重复位号、无网络名的引脚、单引脚网络和未知 BOM 标志等需人工核对的现象。预留脚也可能出现在其中 |

```json
{"id":"schematic.drc","args":{"project":"示例电源板"}}
```

在中控台的「桌面工程」选择「保存 DRC 观察」，或用 `review.drc_capture` 对活动原理图或 PCB 重新执行检查，将必要的规则和对象信息写入新的本机 JSON。用 `review.drc_compare` 读取一份留档，或对比同一范围的两次结果。详见 [DRC 留档、查询与前后对照](docs/drc-reviews.md)。

`schematic.drc` 检查当前原理图，不打开 DRC 面板，不修改或保存工程。`gate_passed` 是原生严格判定。严格判定前后分别读取一次完整明细，要求内容和顺序相同。`total` 按顶层分组计数。判定失败时 `passed` 为 `false`，通过且没有分组时为 `true`，通过却仍有分组时为 `null`，需要查看明细。这些观察来自多次调用，仅核对活动图页的源内容。原生 DRC 与几何审查、网表观察项相互独立。

续页时保留工程和图页，将 `offset` 设为 `next_offset` 并带回上次的 `batch_id`。每页都会重新运行检查。窗口、活动图页、页源、严格判定或完整明细发生变化时，不能拼接前后结果。请清空 `batch_id`，回到偏移量 0 重新检查。

## 系统库选型与引脚核对

遇到工程库标记为 `project`、元数据却报告其它库的实例时，可为 `parts.binding` 显式指定 `scope="project_geometry"`，两次核对当前工程几何中的引脚和焊盘编号。回执会单独说明元数据差异。编号对应不能证明跨库来源或器件绑定。

用 [候选选型](docs/parts-selection.md) 的 `parts.select` 比较系统库中 1～8 件指定器件。将硬性条件和偏好分开列出，规格支持单位、区间和公差。用 [工程库编号核对](docs/parts-binding.md) 的 `parts.binding` 检查已有符号各单元与同库封装的编号关系。两项均为只读查询。

要[自建工程库器件](docs/project-library.md)，可以先用 `parts.layout` 在本机按毫米生成双排或四边贴片器件的端子表，支持独立 EP。用 `parts.libraries` 核对活动图页的工程库，填写名称，核实引脚用途，再将 `design` 中的参数交给 `parts.create_preview`。中控台可联动查看符号与 0.001 mil 网格的焊盘。确认后再用 `parts.create_apply` 按编号新建并关联符号、封装和器件。每一步都可能立即保存到工程库。只备份活动页，部分完成时须先按回执核查已有对象。

已有符号和封装时，用 [工程库关联](docs/project-library-link.md) 核对两份原文、几何和端子编号。通过 `parts.link_preview` 和 `parts.link_apply` 只创建新器件，保留原有定义。

已在同一窗口核实的创建或关联回执可用于[放置自建器件](docs/project-library-placement.md)。用 `parts.place_preview` 查看引脚位置，确认后再用 `parts.place_apply` 放置一个实例，不要求供应商料号。

用 `parts.creation_status` [复查自建器件](docs/project-library-recheck.md)，可在原工程窗口和活动页按原计划号核对三类对象、两项关联和端子对应。当前观察会单独显示，不改写原回执。

放置后，用 `parts.placement_status` [复查放置实例](docs/project-placement-check.md)。按原放置计划记录的图元标识逐项核对器件、单元、位置和引脚坐标。当前观察与原回执分开保留。

通过已打开工程的桌面 CLI 访问系统器件库，在线查询可能联系器件库服务。以下两个入口使用 `eda_read`，不会写入个人库或放置元件。另可通过 [库和实例查询](docs/parts-and-report.md) 核实工程器件、符号、封装，或用 `parts.compare` 比较两件候选。

```json
{"id":"parts.search","args":{"project":"示例电源板","codes":["C25804","C14663"],"attributes":["Value","Tolerance"]}}
```

- `codes` 接受 1 到 20 个不同的立创料号。只返回精确匹配项，未匹配的料号列入 `missing`。也可单独传 `query` 按关键词查找，`page` 从 1 开始，`page_size` 默认 10，最大 50。满页仅表示可能还有结果。
- `attributes` 最多 12 个字段名，区分大小写，缺少的值为 `null`。返回来源和查询时间，规格取自系统库当次结果。
- 从选中的结果读取 `device_id`，可同时指定 `expected_part` 校验料号。下例默认检查符号与封装的引脚、焊盘数量、缺号、重号和未编号项。

```json
{"id":"parts.inspect","args":{"project":"示例电源板","device_id":"<device-id>","expected_part":"C25804"}}
```

器件详情的 `device.symbol_geometry_status` 和 `device.footprint_geometry_status` 分别标明符号、封装证据。选择多单元符号时须能核实所选单元。系统库给出的手册地址只有在域名和 HTTPS 链接符合条件时才展示，状态见 `device.datasheet_status`。工具不会下载手册。关键词和料号查询的属性名、过滤字段名限定为 1 至 128 个字符，忽略空值，拒绝凭据、网址、手册及三维模型字段。

`view` 可选 `summary`、`pins`、`pads` 或 `attributes`，支持 `offset` 和 `limit`。符号局部坐标单位为 10 mil，封装局部坐标为 mil。多单元符号先从 `device.sub_parts` 中选取 `sub_part`，比较仅针对选中单元。几何不可用时比较结果为空。编号差异需复核，编号一致也不能保证电气或机械兼容。

在中控台的系统库结果中，点击某行「详情」会带入这件器件的 ID 和可核对的料号。若已在「桌面工程」选择含活动原理图页的同一工程，可按行带入「单件预览」或「模块模板」。多单元器件应先查询详情，选定符号单元。请填写实际放置位置或模板原点，核对图页 ID，然后手动执行预览。参数带入不会放置器件，保存选项默认关闭。

### 放置前比较候选器件

用 `eda_read` 调用 `schematic.substitution`，将当前图页上的普通器件与系统库的指定器件对照。精确的图纸原语 ID 和候选系统库 ID 分别来自 `schematic.page` 和 `parts.search`。

```json
{"id":"schematic.substitution","args":{"project":"示例电源板","project_id":"<project-id>","page_id":"<page-id>","id":"<primitive-id>","device_id":"<system-device-id>","expected_part":"C25804","view":"pins"}}
```

- 默认 `summary` 按编号汇总风险。`fields` 比较料号、单元、符号、封装、位号模板、BOM 和转 PCB 设置。显示名与库器件名可以不同。`units` 列出候选单元，多单元器件须给出明确的 `sub_part` 才能投影引脚。
- `pins` 按编号比较，`terminals` 可逐个核对空号或重号，`contacts` 列出当前位置及预测位置与同页导线或其他普通器件引脚的几何接触。这三种视图都可按 `pin_number` 筛选。
- 投影保留原锚点、旋转和镜像，坐标单位为 10 mil。留意 `unavailable` 和 `contact_scope`。位置不变仍可能有引脚含义变化，几何结果不能证明电气等效。查询不修改图纸。

## 当前 PCB 与规则检查

在目标工程中激活 PCB 标签，从 `project.documents` 核对当前文档。用 `eda_read` 读取 PCB，按需指定 `project_id` 和 `pcb_id`。不自动切换文档或保存设计。

```json
{"id":"pcb.inspect","args":{"project":"示例电源板","view":"outline","limit":10}}
```

- `summary` 默认统计层、网络和各类图元。`nets` 保留原生网络条目数，`named_nets` 排除空网络。包含所有层的线段数，不能当作布线数量。API 坐标以数据原点为基准，`canvas_origin` 表示画布原点相对数据原点的偏移。
- `layers` 读取原生层，`outline` 列出板框层 11 的线、圆弧和折线路径。另列板框图元的整体外接框。没有据此判断板框闭合或开槽。
- `components` 查看位置、层面和封装。`pads` 默认包括封装内焊盘，提供 `component_id` 可限定到单个已放置封装。
- 焊盘的 `default_pad_evidence.status` 取值为 `matched`、`conflict` 或 `unavailable`。仅在板级记录可唯一匹配且原生属性一致时给出 `default_pad_mil`。原生 `shape` 中圆焊盘第一维可能按毫米保留三位小数，第二维仍为 mil。尺寸以源记录为准。重复 ID 按筛选和分页前的列表判断。封装焊盘不套用独立焊盘的尺寸。
- `tracks` 和 `arcs` 按层号 1、2 和 15 至 44 列出直线和圆弧，不保证每层均为已启用的信号层。`nets`、`vias`、`texts` 读取网络名、过孔和文字。`copper` 返回铺铜区域定义，不重新铺铜或统计实际铜面积。位置单位为 mil，角度为度。
- 按视图可用 `id`、`layer`、`net`、`designator` 等精确筛选。分页采用 `offset`、`limit`。参数适用范围以 `eda_schema` 为准。

```json
{"id":"pcb.drc","args":{"project":"示例电源板","mode":"run","limit":10}}
```

默认 `run` 在首页启动规则检查，刷新宿主结果并立即复读。只有核对活动板、检查前后板源和两次结果后，`result_scope` 才是 `fresh_run`。未运行、进行中、未完成或计数矛盾时，`passed` 为空。`reported_violations` 是原生报告数量，`total` 是可读取明细的行数，`detail_count_matches` 表示两者是否一致。

`last` 仅读取缓存，保留原生 `state` 和计数。缓存无法证明原检查属于当前板和修订，`result_scope` 为 `cached_unattributed`，`passed` 始终为空。需要当前结论时单独在首页运行 `run`。

若返回 `next_offset`，保持工程和 PCB 不变，改用 `mode: "last"`，把上次的 `batch_id` 原样带回，将 `offset` 设为 `next_offset`。批次比对覆盖当前板源、检查时间、状态和全部有序明细。批次不同会拒绝续页，避免拼接两次检查。没有有效时间戳时只显示首页。批次相同也无法证明缓存的原始归属。

### 从焊盘查到路径

两颗同网焊盘之间存在障碍时，用 [焊盘间路径避障](docs/pcb-routing.md) 的 `pcb.route_pads`。同层直角路径用 `path="avoid"`，需要 45° 削角时用 `path="avoid_45"`，以整路复检结果为准。允许信号层之间换层时用 `path="avoid_layers"`，在 `multilayer` 指定可用层、终点层、过孔尺寸和数量上限。三种搜索都要给出 `min_foreign_copper_gap_mil`。多网用 `pcb.route_group`，同组前序走线占用本层，贯穿孔占用所有层。每次改板后重新核对后续路径。规划不写入 PCB。

同板有多对焊盘需要同时考虑时，使用 `pcb.route_group` 按顺序试排 2 至 8 个不同网络，填写异网铜和板边最小净距。先生成的同层候选会占用空间。遇到某一对无解时仍可查看其余结果。每条候选都需单独带入 `pcb.route` 复核，改板后请重新试排。

为差分对准备两条路径时，可用 [双线路径预检](docs/pcb-route-pair.md) 的 `pcb.route_pair` 同时检查平面长度差、两线铜距、同层平行覆盖和换层顺序。给出 `length_tuning` 可在指定直线段试算局部 U 型补长。确认板面未变后逐条进入 `pcb.route`。长度比较不含孔壁，不据此判断时延或阻抗。

同层有 3 至 8 对同序焊盘时，用 [总线扇出](docs/pcb-route-bundle.md) 的 `pcb.route_bundle` 比较正交或 45° 路径。可指定折转位置，检查所有线路对的铜边净距。每次仅交接一条到 `pcb.route`，沿用板面修订。已有线段需带回真实图元 ID 复查。

`pcb.inspect` 可查 `pad_links`、`netlist`、`net_objects`、`rules` 和 `component_bounds`。这些观察的续页需带回原来的 `expected_snapshot`。要对照同一逻辑板两侧，先在原理图用 `board.capture_schematic` 取得本机 15 分钟有效的标识，再切换到 PCB 读 `board.compare_netlist`。两次读取独立，网名相同不能证明已经布通。选择 [变更清单](docs/board-change-list.md) 的 `view: "changes"`，可按候选、歧义和证据不足筛选器件、位号、封装引用及引脚网络差异。首次采集加 `check_project_footprints: true`，还可按封装编号复查当前工程库定义，分别显示两侧的覆盖数和跨库器件对的结果。只提供复核依据，不自动执行 ECO。

在[单项 ECO](docs/board-eco.md) 中，可按原理图改一个 PCB 位号，或把一个通过接触预检的器件焊盘改接到板上已有的目标网。选择一条可交接候选，用 `board.eco_preview` 核对身份、现值和目标值，确认后用 `board.eco_apply`。工具不会布线或自动保存。

要复查多项变更，使用 [整板复核](docs/board-eco-review.md) 的 `board.eco_review` 先记录基线，再对照复查。全工程只有一份原理图且证据完整时，可在基线之后回到原标签重新采集，用 [原生整板导入](docs/board-eco-native.md) 的 `board.import_preview` 预检。只有 `board.import_apply` 会请求编辑器导入，原生界面由操作者处理。请求已发送不代表导入完成，请用原基线复查。

在中控台按[工程变更分步引导](docs/board-eco-workflow.md)操作。手动切换编辑器标签后刷新桌面工程目录。引导会保留这次采集及基线的关系，下一步只预填表单。

`pcb.route` 核对给定折点、过孔、首尾焊盘及可选板边条件。`pcb.placement` 根据明确起点和目标位置检查移动清单。清单只生成一项可带入的预览参数。执行后需核对回执再继续。详见[手动布线、摆件、图形、原位修改和覆铜](docs/pcb-workflows.md)。

### 按几何核对走线和孔距

要重新排列器件，可以先用 [布局草稿](docs/pcb-placement.md) 中的 `pcb.arrange` 对齐、等距分布或按矩阵放置。固定器件、禁放矩形和净距限制会带入 `pcb.placement`。工具只返回草稿，逐步预览并确认后才移动器件。原有走线的连接需要重新检查。

```json
{"id":"pcb.audit","args":{"project":"示例电源板","view":"contacts","relation":"different_nets","limit":10}}
```

`summary` 给出建模数量和覆盖范围。`contacts` 区分铜面正交叠与接近相切的对象对，可按 `same_net`、`different_nets` 或 `unnamed` 筛选。`groups` 给出同名网络中有正交叠的几何分组。`unmatched` 列出未观察到同网接触的线端和过孔，连接也可能由模型外的焊盘等对象提供。

除 `summary` 外均可按原语 `id` 查询。`target_modeled` 在网络、接触关系和分页筛选之前判定该 ID 是否进入相应的铜或孔模型。`false` 表示没有建模，`true` 时筛选后仍可能没有结果，省略 ID 时为 `null`。铜模型的 `pair_search` 给出比较范围。按 ID 查 `groups` 时会对目标所在的整个具名网络做分组，保留间接连接，只返回目标本身的成员行。

`hole_distances` 和 `edge_distances` 分别查圆孔之间、孔边到板框直线中心线的最近距离，单位为 mil。`nearest.gap_mil` 保留原始数值。`gap_relation` 为 `negative_gap` 表示名义范围交叠，`positive_gap` 表示分离，`within_numerical_band` 表示落入 `numerical_band_mil`，此时正负号不可靠。只识别受支持的过孔、居中圆形焊盘孔及独立圆形槽区。长槽及尺寸互相矛盾的孔不按圆孔计算。没有可用板框时最近边为 `null`。孔心内外判断仅适用于单个与坐标轴平行的四边矩形。

铜模型只包含能确认已启用的信号层上的直线和普通贯通过孔在这些表层上的铜环。即使两面铜环都无法确认，支持的钻孔仍可参与距离计算。焊盘铜面、弧线、铺铜、填充、平面层和内层过孔连接均未加入连接计算。按 `coverage` 复核缺失范围，需电气规则结果时另用 `pcb.drc`。

### 预览、执行和复查 PCB 变更

在 `project.documents` 核对工程 ID 和活动 PCB ID。先用 `eda_read` 预览单个对象的操作。下面的示例在顶层丝印放置文字，位置和尺寸用 mil，角度用度。

```json
{"id":"pcb.preview","args":{"project":"示例电源板","project_id":"<工程 ID>","pcb_id":"<活动 PCB ID>","change":{"kind":"add_text","at":{"x":500,"y":400},"layer":3,"text":"REV B","font_size":60,"line_width":6,"rotation":0,"mirror":false},"save":false}}
```

将返回的 `request` 对象和 `plan_id` 原样作为 `pcb.apply` 的参数，入口为 `eda_write`。工具会重新检查窗口、文档、内容和操作前提，在本机备份板源后执行。默认不保存。`save: true` 会在读回通过后保存整块活动 PCB，包括预览时已有的未保存修改。确认没有无关改动后再选择保存。

- `add_outline_polygon` 接受不重复首点的直边闭合轮廓。`modify_npth_pad` 按原语 ID 调整独立非金属化圆孔的位置或孔径，保留默认盘径与编号。[板框与孔位操作](docs/pcb-workflows.md)
- `add_outline_rect` 以最小、最大坐标创建矩形板框。`add_text` 创建顶层或底层丝印。`add_npth_pad` 创建独立非金属化圆孔焊盘，必须指定编号、孔径和焊盘直径。
- `move_component` 在原层面移动和旋转未锁定的封装。位置及等效角度都不变时返回 `no_change`，不生成可执行计划。`add_track` 创建直线。检查板源记录与原生线段列表，拒绝同层内部交叉、T 形接点或重叠。仅共用端点或不同层的交叉不因此被拒绝。`add_via` 创建普通通孔，要求两面铜层启用、所需层信息唯一、已启用铜层未锁定。网络名必须已存在，也可显式传空字符串表示不指定网络。
- `add_pour_rect` 在已有命名网络上定义矩形铺铜区域，不重新铺铜。编辑器分配名称、优先级和绘制线宽。用 `pcb.inspect` 的 `copper` 视图核对实际值。`remove` 通过原语类型和精确 ID 删除板级对象。源记录须能证明目标独立、未锁定、不属于分组或分区，且关键属性必须与原生接口相符。不能删除封装实例或封装内焊盘。删除独立非金属化孔只支持无网络、居中圆孔和可核实的默认焊盘形状，不支持分层特殊焊盘。
- 桌面端可能随无网络图元初始化或移除空网络及其默认规则。回执 `source_delta` 分别记录初始化、移除和快照的顺序编号。仅在核对默认规则且没有其他空网络依赖证据时才认可同步移除。新增原语会从原生接口与板源记录两处核实几何和关键属性。对象查询返回的过孔与圆孔直径用 mil。焊盘的原生 `shape` 数组可能混用单位，应优先查看 `default_pad_mil`。该字段只给出板源中能独立匹配的默认焊盘形状和尺寸，无法核实时为 `null`。
- 操作以图元回读和整板变更范围核对为准。保存与手工编辑之间仍有竞争可能。遇到 `outcome_unknown`、保存失败或超时，用相同的计划编号读取 `operation.status` 并核对原生图元。已产生的变更不会自动撤销，不应直接重试。重开后编辑器可能重写显示、层属性和默认规则。需要验证持久化时，重开后逐项检查图元和规则。按需另行运行 `pcb.drc`，核实连通、布局和制造规则。

### 导出 PCB 资料

用 [装配清单对账](docs/pcb-assembly.md) 的 `pcb.assembly_compare` 逐位号比较当前板、物料表和贴片表。默认在内存中读取原生 CSV，也可分别选用嘉立创导出的本机 CSV 或单表 XLSX，两张表允许不同格式。按 `status` 查缺项、重号、面别冲突、明确排除或证据不足的记录。外部表格的来源、坐标原点与角度仍需另行核对。

用 `eda_write` 调用 `pcb.export`。从 `project.documents` 取工程和已激活 PCB 的 ID。目标必须是现有本地目录里的新文件，扩展名与格式匹配。每次导出一个文件。装配 STEP 原文上限 32 MiB，其余 PCB 格式为 10 MiB。超过 5 MiB 时在桌面端无损压缩传输，压缩后的数据和格式信息仍须符合 CLI 的回包上限。磁盘文件保留原始内容和扩展名。

```json
{"id":"pcb.export","args":{"project":"示例电源板","project_id":"<工程 ID>","pcb_id":"<当前 PCB ID>","format":"gerber_zip","output":"<新文件的绝对路径，扩展名为 .zip>"}}
```

| 格式 | 宿主输出与校验 |
|---|---|
| `viewport_png` | 当前缩放下的可见图面。检查 PNG 块、校验码和解压的扫描行。 |
| `bom_csv` | 原生物料 CSV。核对表头及每一行的列数。 |
| `bom_xlsx` | 当前 PCB 的原生物料工作簿。核对文件结构、各成员校验和、工作表链接，未逐格核对采购数量或器件覆盖。 |
| `test_point_csv` | 原生测试点 CSV。核对必需列与记录，`data_rows` 可为 0。坐标数值不代表已核实单位或制造原点。 |
| `test_point_xlsx` | 原生测试点工作簿。检查工作簿链接和成员校验和，测试点数、实际坐标与板面需另查。 |
| `pick_place_csv` | 以 mm 请求贴片坐标。回执中的 `format_check.placement_summary` 汇总位号、板面、SMD 标记、旋转和三组坐标的单位证据。器件覆盖和原点需另行核对。 |
| `pick_place_xlsx` | 以 mm 请求的原生贴片坐标工作簿。检查包内成员和工作表链接，按原字节保存。另行核对位号覆盖、面、旋转、实际单位和 Gerber 原点。 |
| `pads_netlist_asc` | 按同一活动标签与板源连续读两次 PADS 声明。比对通过后把第一次的完整正文写入新 `.asc` 文件。实际编码 UTF-8，头内如有 CP936 声明会单独报告。 |
| `assembly_step` | 指定新 `.step` 文件，按装配体请求器件模型（最多 32 MiB，实体定义和不同引用编号各最多 50 万个），关闭按高度生成替代模型。宿主可能加载关联模型。只有原本以 STEP 导入的模型可随板导出。检查 Part 21 文件结构和实体引用，器件覆盖、位置和碰撞需在机械 CAD 中另行核对。 |
| `gerber_zip` | 请求毫米制光绘和金属化、非金属化钻孔资料。光绘 X/Y 各为 4 位整数、5 位小数。核对压缩包结构、各成员长度、CRC 和已识别制造文件的结束标记。 |

`gerber_zip` 要求每个已识别的光绘文件声明 mm 和 `X45Y45`，每个已识别的钻孔文件声明 mm。声明冲突、缺失、不支持或与请求不符时不写出文件。`format_check` 单列光绘坐标格式、钻孔单位及辅助文件数量。可能没有识别到钻孔文件，不能据此断言钻孔资料齐全或不需要打孔。未验证钻孔坐标格式、金属化分类与覆盖率。

CSV 按原字节保存，可能采用 UTF‑16LE 和制表符。导入表格软件时按 `format_check` 中的编码和分隔符选项以文本读取，避免把原始字段当公式执行。回执另列板源前后比较、文件 SHA‑256 和本地回读结果。不会保存或编辑 PCB。仍需复核器件是否齐全、层叠、钻孔位置和实际制造图形。

## 导出原生图面或资料

使用 `eda_write` 指定当前工程名、工程 ID、活动原理图页 ID 和一个新文件的绝对路径。可先用 `project.documents` 核对 `editor.project_id` 和 `active.id`。示例中的两个 ID 和路径需要替换。

```json
{
  "id": "schematic.export",
  "args": {
    "project": "示例电源板",
    "project_id": "<project-id>",
    "page_id": "<active-page-id>",
    "format": "png",
    "output": "<absolute-path>/drawing.png"
  }
}
```

| 格式 | 可选范围 | 保存影响 |
|---|---|---|
| `png` 不传 `scope` | 由宿主默认图面接口决定 | 无需 `confirmed_scope` |
| `svg` 不传 `scope` | 由宿主默认矢量接口决定 | 可能触发保存，须确认 |
| `png`、`svg` 指定 `scope` 及 `pdf` | `page` 或 `schematic`，PDF 默认当前页 | 可能触发保存，须确认 |
| `csv`、`xlsx` | 原理图上下文的原生 BOM | 无需 `confirmed_scope` |
| `json` | 原理图上下文的原生网表 | 可能触发保存，须确认 |

先用 `editor.save_scope` 读取同一工程和图页，参数 `document_id` 填 `page_id` 的值。对需要确认的格式，核对其 `open_documents` 和所有待保存编辑，确认 `can_confirm_export_scope` 为真后，将 `scope_id` 作为 `confirmed_scope` 交给导出请求。此时无需执行 `editor.save`。未触发确认的格式请省略 `confirmed_scope`。原生生成器可能在文件写出前保存内容，即使导出失败也应先检查编辑器。`host_saved: null` 表示无法核实实际保存状态。

目标须是已有本机目录中的新文件，后缀与格式一致，单个文件最多 10 MiB。超过 5 MiB 的原文件在内存中无损压缩后通过桌面 CLI 传输。压缩体最多 6,225,920 字节，完整回包仍须符合桌面限制。回执的 `transfer` 记录传输方式，磁盘文件保留原始字节。物料核查报告单列输入网表的 `netlist_bytes`、`netlist_transfer` 和 `netlist_sha256`。若压缩或回读失败，先核对宿主是否已经保存，再决定后续步骤。

Windows 下拒绝 UNC、设备、备用数据流、路径回退和经过重解析点的目录。请勿在导出时替换目录。成功后核对范围、文件大小、格式检查与磁盘回读的 SHA-256。若宿主未提供所选生成器，或多页返回了压缩包，将停止并说明原因。不会自动改换格式。图页清单不能证明所有内容都进入了导出物，交付前请检查页数、内容和单位。

只想查看当前画面可用 `eda_read` 调用 `editor.viewport`。按指定料号、数量、型号、封装核对原生网表并生成 HTML 或 JSON 报告，请使用 [`schematic.report`](docs/parts-and-report.md)。

## 核对原理图变更

用 `eda_read` 调用 `schematic.preview` 查看变更前的目标、内容指纹 `revision` 和十分钟内有效的 `plan_id`。预览本身不写文件、不修改或保存图纸。参数中的 ID 需来自当次 `project.documents` 查询。

```json
{
  "id": "schematic.preview",
  "args": {
    "project": "示例电源板",
    "project_id": "<project-id>",
    "page_id": "<active-page-id>",
    "change": {"kind":"add_text","x":100,"y":150,"text":"电源输入"},
    "save": false
  }
}
```

可预览 `add_text`（坐标单位 10 mil）、`replace_text`（给出文本原语的 `id` 和新 `text`）、`remove_text`（给出 `id`）及 `save_document`（要求 `save: true`）。保存作用于当前原生文档，也可能包含其他待保存的改动。预览绑定本次会话、项目、活动图页、标签、内容与操作参数。内容比较仅忽略每次读取都会变化的文档头客户端、更新时间和序列化版本字段。

### 逐步预览原理图模块

用 `eda_read` 直接调用 `schematic.module`。先在目标图页上核对原点和空位，用 `parts.search`、`parts.inspect` 查询系统库 ID、单元和引脚编号，替换示例中的占位符。系统库查询可能联网。模块预览一次至多给出一个可执行计划，不会自动修改图页。

```json
{
  "id": "schematic.module",
  "args": {
    "project": "示例电源板",
    "project_id": "<project-id>",
    "page_id": "<active-page-id>",
    "origin": [300,450],
    "parts": [
      {"alias":"left","device_id":"<system-device-id>","expected_part":"C25804","at":[0,0]},
      {"alias":"right","device_id":"<system-device-id>","expected_part":"C25804","at":[100,0]}
    ],
    "wires": [
      {"net":"LINK","from":{"alias":"left","pin_number":"2"},"to":{"alias":"right","pin_number":"1"}}
    ],
    "placements": [],
    "wire_ids": [],
    "save": false
  }
}
```

1. `origin` 是当前图页绝对坐标。器件 `at` 和导线 `via` 均为相对原点的整数偏移，单位 10 mil。器件别名与放置点均需唯一。多单元器件指定 `sub_part`。
2. 查看 `step` 和完整的 `request`。确认后把本步的 `request` 与 `plan_id` 原样交给 `schematic.apply`，有效期十分钟。选用 `save:true` 会在本步同时保存该页全部待保存的修改。此操作没有整组撤销，后续失败不会回滚已完成的步骤。
3. 逐项核对回执和图页。将已放器件按模板顺序写入 `placements`，例如 `[{"alias":"left","primitive_id":"<page-component-id>"}]`。再次调用模块预览。结果不明时先查 `operation.status` 与活动页，不要重放。
4. 全部器件放好后，用实际引脚识别两端。核实示例中的引脚确实相向且能直连，必要时调整编号和拐点。每个引脚只用一次，按字符串保留前导零。每条独立路径最多 14 个直角拐点，不得与其他导线或第三个引脚接触。将逐条确认的导线原语 ID 按顺序放入 `wire_ids`，再次预览。
5. `complete:true` 表示当前页可核对所有绑定对象，此时没有下一步计划。之前由谁执行、是否已保存、跨页同名网络的连接效果及规则检查须分别核实。器件中心不同仍可能有图形重叠。

只摆件时可用 `repeat` 指定重复组数和间距，总数最多 64 个实例。核对 `expanded_parts` 后按顺序逐个执行。详见[重复组与批量编辑](docs/schematic-workflows.md)。

### 放置和修改器件

同页有 2 至 24 个器件要与同一个系统库候选对照时，用 `schematic.substitution_batch` 按位号检查。只有全部通过才提供分组预览参数。一次只选择一组，修改图页后重新读取其余目标。

同一页有多个同类器件要换成同一个候选时，用 [批量换料](docs/batch-replace.md) 检查 2～6 个目标。确认前核对整组，执行后逐件查看 `replacement_steps`。中途停止时请先核对当前图页和操作记录，已有步骤可能生效。

单件 `add_part` 默认使用系统库。要复用当前工程库，先通过 `parts.libraries` 和 `parts.asset` 核实器件与关联的符号、封装。在中控台已选定同一工程窗口和目标原理图页时，可从器件详情打开「预览工程库放置」，填写位置并核对单元。请求中的 `change.library_id` 只接受当前工程库的准确标识。仅能读取局部几何、实际归属不同、料号不明或缺少引脚证据时会停止。详见[工程库放置条件](docs/schematic-workflows.md)。

以下每一行都是一个独立的 `change` 示例。先用 `parts.search` 确认系统库的 `device_id` 和料号，多单元器件还须通过 `parts.inspect` 核对要放置的 `sub_part`。放置坐标单位为 10 mil，旋转角可取 0、90、180 或 270 度。

```json
{"kind":"add_part","device_id":"<system-device-id>","expected_part":"C25804","x":300,"y":450}
```

```json
{"kind":"update_part","id":"<primitive-id>","x":350,"y":450,"rotation":90,"mirror":true,"designator":"R12","bom":true,"pcb":true,"properties":{"Label":"输入"}}
```

- 放置后按回执的 `primitive_id` 重新读取 `schematic.page` 的 `components` 与 `pins`。图纸上的 `placed_device_id` 为文档内标识，不能直接当作系统库编号。回读核对新原语、器件名、料号、符号、封装、可用的厂商和型号、单元及引脚编号。
- `update_part` 和 `remove_part` 使用当前页上普通器件的原语 `id`。更新至少一个字段，坐标成对传入。改动部分自定义属性时保留其余字段，若现有值无法按字符串安全保留会拒绝更新。位号只查当前页重名。自定义属性仅接受字符串，禁止通过属性覆盖器件、符号、封装等受管字段。删除只传 `kind` 和 `id`。
- 移动或删除器件可能改变电气连接。请在保存前复查引脚、导线、物料和原生网表。仅修改名称或自定义值不会替换系统库器件。

要实际换件，先用 `schematic.substitution` 检查差异，再用 `schematic.preview` 预览下列操作。将 `save` 设为 `true` 会同时保存这张图页上的其他待保存改动。请先确认当前页状态。

```json
{"id":"schematic.preview","args":{"project":"示例电源板","project_id":"<project-id>","page_id":"<page-id>","save":true,"change":{"kind":"replace_part","id":"<primitive-id>","current_part":"C25804","device_id":"<new-system-device-id>","expected_part":"C22775"}}}
```

- 仅接受可唯一定位的普通器件和仅含一个单元的系统库候选，要求新旧料号不同、封装名相同、针号唯一且投影坐标一致。现有引脚必须能确认未设禁连。核对 `before.instance`、`before.candidate` 和 `before.contacts` 后再调用 `schematic.apply`。
- 替换走编辑器原生异步接口。执行后检查当前页和源记录，核对位号、唯一标识、位置、方向、BOM 和转 PCB 设置、引脚与接触导线。检查通过才请求保存并复查。若回执显示 `source_accepted` 为真而结果未确认，先复查现场，切勿自动重试。
- 编辑器可能重置自定义属性。保存后请核实物料参数、属性、网表和 PCB 关联，封装同名与接触一致无法保证可互换。

### 导线、端口与图形

`schematic.preview` 的 `change` 也可以使用 `drawing`，在 `edit` 中给出一项明确的操作。以下示例用实际引脚 ID 连接两个端点。整数坐标和长度的单位为 10 mil。

```json
{
  "kind": "drawing",
  "edit": {
    "kind": "add_wire",
    "points": [[100,100],[180,100],[180,150]],
    "net": "SENSE",
    "pins": [
      {"component_id":"<part-a>","pin_id":"<pin-a>"},
      {"component_id":"<part-b>","pin_id":"<pin-b>"}
    ]
  }
}
```

- 新导线使用 2～16 个顶点，水平和垂直段交替。不能自交、接触已有导线或穿过其他网络标记。逐一声明接触的普通器件引脚，每个端点最多一个，不得使用禁连引脚。空端不填写引脚。范围仅限当前页，网络名可能影响其他页。
- 预览与创建前分别检查原生导线列表和图页源记录。任一侧发现已占用的路径或无法核实的导线时，停止新增。创建后再检查新增导线和相邻分支，发现额外接触时停止后续保存并要求复查。小数斜线等无法精确区分的接触按可能相交处理。
- `rename_wire` 给出 `id` 和新 `net`，`remove_wire` 只需 `id`。两者都处理整条独立导线，包括其全部线段。预览列出接触的引脚。核对时允许段序和端点方向变化。对相交、含连接端口或无法核实几何的对象会拒绝操作。
- `add_net_flag`、`remove_net_flag` 在单页原理图中按导线 ID 和明确网名增删电源或地标志。只支持可独立核对的空闲端点及原生标志。请核对[标志样式与位置限制](docs/schematic-workflows.md)。
- `add_net_port` 需要 `net`、`direction`（`IN`、`OUT` 或 `BI`）、`x`、`y`。位置须是同名导线的唯一空闲端点。回读核对网络、位置、类型、旋转及镜像。方向按请求交给编辑器，未单独核验方向。删除端口用 `remove_net_port` 和该端口 `id`。
- 矩形 `add_rectangle` 传入左上角 `x`、`y` 和正数 `width`、`height`。圆 `add_circle` 传入圆心 `x`、`y` 和正数 `radius`。`add_polygon` 的 `points` 为 3～64 个图形顶点。三点圆弧使用 `add_graphics` 或 `update_graphics` 中的 `shape:"arc"`。可用 `remove_rectangle`、`remove_circle`、`remove_arc`、`remove_polygon` 配合精确 `id` 删除对应类型的图形，绑定图页的矩形除外。
- 查看结果时，导线用 `schematic.page` 的 `wires`，端口用 `components`，图形用 `graphics`。另用 `schematic.audit` 查看接触，用 `schematic.netlist` 确认原生网络。

按明确器件与脚号连接可选 `connect_pins`。实测引脚与自动直角折点允许 5 mil 半格，手写 `via` 和 `add_wire.points` 仍是 10 mil 整数坐标。带线移动器件、延长或重走导线、移动网络端口、整网更名、禁连标记、成组图形、批量位号与属性标注的请求示例见[原理图操作](docs/schematic-workflows.md)。成组请求可能只完成一部分。请核对已确认步骤和实际文档。

### 执行、备份和核对结果

确认预览中的工程、图页、原始对象和保存范围后，用 `eda_write` 调用 `schematic.apply`。在 `args` 中传入从预览结果原样取得的 `plan_id` 和 `request` 两个字段。不要重组或更改请求。仅变更实际预览过的对象。

- 同一状态目录中的服务按工程加锁。写入前重新核对内容、会话、文档和标签，备份原始图页，并在桌面侧再次比较文档内容。窗口、参数、标签或图纸改变时请重新预览。
- `verified` 表示编辑器当前内容经回读吻合，`saved` 表示宿主报告保存成功。长期持久化需在保存并重新打开文档后另行验证。未要求保存的修改会留在当前编辑器中。
- `before_revision` 和 `after_revision` 用于比较执行前后的图页内容。单独 `save_document` 要求内容与预览一致。编辑后要求保存时，程序在读回、请求保存前和保存后检查页面正文，忽略文档头的客户端、更新时间和版本字段。并发操作仍可能发生，请在执行期间暂停手工编辑。
- 若回执 `phase` 为 `before_save`，核查保存前最后一次读取。`save` 表示进行到保存调用，`saved` 为 `null` 时无法确认宿主是否保存。`after_save` 表示已收到成功响应并进入复核。即使 `saved` 为真，仍须核对 `state` 和 `verified`。
- 每次提交写入前留存回执。可通过 `eda_read` 调用 `operation.status`，传入 `{"plan_id":"<完整计划编号>"}` 查看执行记录及备份完整性。计划编号只能用一次。超时、`pending_or_unknown`、`unknown` 或保存失败时，先检查当前图纸和回执，避免重复修改。
- `saved` 记录宿主的保存应答。已收到确认后切换了标签，可能看到 `saved: true` 和 `state: "unknown"`。此时最终内容尚未核实。`saved: null` 表示未能确认保存结果。仅明确拒绝保存才会标记 `save_failed`。
- Windows 默认记录目录为 `%LOCALAPPDATA%\exiaor-jlceda-mcp\operations`，可用 `EXIAOR_JLCEDA_STATE` 指定独立的本地磁盘绝对路径作为 `operations` 的父目录。不接受 UNC 共享、设备路径或重解析点。多个客户端应共用同一目录。锁不阻止用户手工编辑或其他系统写入。
- 备份 `before.txt` 是当前页的原生源码，可能包含私有设计，不是完整工程备份。记录保留在本机，未实现自动还原。请勿公开分享原始回执和备份文件。

如需单独保存、核对潜在关联页，或在保存后关闭并重开该标签，先读取 `editor.save_scope`。保存、改动和异常复核示例见[保存范围与操作复查](docs/desktop.md)。`operation.recheck` 在原窗口、原工程和活动文档中对照备份与回执，不重试修改。

### 查找本机记录和中止尚未开始的计划

以 `eda_read` 调用 `operation.history`，只传递目标工程 ID 和分页条件。按执行起始时间倒序列出本机状态目录内归属于此工程的操作。索引只检查备份文件是否存在，`incomplete` 为真时请核对记录目录。用 `operation.status` 查看单笔回执的备份校验和、目标文档及修订号比对、恢复建议。它只检查本机记录，不访问工程。未知、部分完成或校验不符时回到原文档查证，不能凭旧回执判断当前状态。

```json
{"id":"operation.history","args":{"project_id":"<project-id>","limit":5}}
```

在实际修改开始前，可用 `eda_write` 调用 `operation.cancel` 占用一个尚未过期的桌面计划编号。调用方须持有完整编号。预览没有本机登记，因此取消无法核验计划来源或工程，成功只表示在同一状态目录中阻止这个编号开始。按编号查 `operation.status` 可看到 `cancelled`，取消本身不计入工程历史。已开始的操作继续执行。其他编号、不同状态目录和文件渠道不受影响。

```json
{"id":"operation.cancel","args":{"plan_id":"<plan-id>"}}
```
