# Windows 便携包快速上手

无需安装桌面 EDA 即可完成本机自检、单页示例和双页接线示例。

## 1. 解压并自检

把整个压缩包解压到固定目录，保留随包声明。双击 `exiaor-jlceda-mcp.exe`，在「客户端接入」查看「本机自检」。可点「重新自检」复查。通过表示本机程序能启动自己的 `serve` 子进程，完成握手、列出四个入口、读取版本并正常退出。外部客户端和桌面 EDA 的连接请分别按下文核对。

中控台需要 Microsoft Edge WebView2 运行时。如果双击没有打开界面，可在程序目录打开 **PowerShell 7**。用 `--version` 查看版本，用 `--help` 查看命令。下方的终端和文件示例都可以独立运行。需要查看中控台的启动提示时运行以下命令。

```powershell
.\exiaor-jlceda-mcp.exe console
```

下面的终端示例在同一个 PowerShell 7 窗口按顺序执行。先设置当前窗口的 UTF-8 输入输出，核对本机服务版本。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = (Get-Item -LiteralPath '.\exiaor-jlceda-mcp.exe').FullName
& $exe check
'{}' | & $exe read server.info --stdin
```

## 2. 在本机创建并回读一个示例

用中控台时，进入「文件工程」→「构建示例」，填写一个尚不存在的新目录，执行预览。核对后点「带入写入参数」→「核对并写入」。确认后点「查看新工程」，目录指纹与写出时一致才会成为当前选择。

也可以选择「多页器件示例」。预览表应显示两页、三个实例和每件两个引脚。J1 和 J2 位于接口页，J3 位于扩展页。两种示例都需要自行指定新目录，打开示例不会执行写入。

用终端时，示例会在本机临时目录下选一个新目录名。第一段只预览，返回的 `applied` 应为 `false`。

```powershell
$dest = Join-Path $env:TEMP ('Demo-' + [guid]::NewGuid().ToString('N'))
$draft = @{
  output_dir = $dest
  schematic = '示例原理图'
  pages = @(@{ title = 'P1'; texts = @(@{ x = 20; y = 30; value = '你好' }) })
}
$plan = $draft | ConvertTo-Json -Depth 10 -Compress | & $exe read file.create_preview --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$plan.plan_id -or $plan.applied -ne $false -or
    $plan.request.output_dir -cne $dest -or $plan.request.schematic -cne $draft.schematic -or
    $plan.request.pages.Count -ne 1 -or $plan.request.pages[0].title -cne 'P1' -or
    $plan.pages.Count -ne 1 -or !$plan.pages[0].document_id -or $plan.pages[0].title -cne 'P1') {
  throw '预览与预期工程不符，请先核对目录和图页。'
}
$plan.request | ConvertTo-Json -Depth 10
```

核对输出目录和图页。确认要创建后，请在十分钟内执行第二段。程序会写出新工程，从磁盘回读并比对摘要。成功时可看到 `True` 和图页记录。若中断，请先检查新目录，保留可能未写完的文件。

```powershell
$inputData = @{ request = $plan.request; plan_id = $plan.plan_id }
$created = $inputData | ConvertTo-Json -Depth 10 -Compress | & $exe write file.create --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $created.verified -ne $true -or $created.applied -ne $true -or
    $created.plan_id -cne $plan.plan_id -or $created.output_dir -cne $dest -or
    $created.output_sha256 -cnotmatch '^[0-9a-f]{64}$' -or $created.entry -cne $plan.entry) {
  throw '写出未核实，请保留目录并检查原结果，不要重复写入。'
}
$view = @{ path = $created.output_dir; view = 'documents'; doc_type = 'SCH_PAGE' }
$check = $view | ConvertTo-Json -Compress | & $exe read file.inspect --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $check.project.sha256 -cne $created.output_sha256 -or
    $check.project.entry -cne $created.entry -or $check.total -ne 1 -or $check.items.Count -ne 1 -or
    $check.items[0].doc_type -cne 'SCH_PAGE' -or $check.items[0].id -cne $plan.pages[0].document_id -or
    $check.items[0].title -cne 'P1') {
  throw '回读的工程指纹或图页与写出结果不符。请保留目录并查明原因。'
}
$check.project.sha256 -ceq $created.output_sha256
$check.items
```

示例生成一张带文字的原理图页。摘要一致表示文件核验通过。如果希望保留这个示例，请将 `$dest` 指向长期保存的新目录再做预览。桌面导入和电气连通仍需另行验证。

### 试运行双页接线和导出

在解压目录的 PowerShell 7 窗口运行 `.\eprj-roundtrip.ps1 -OutputDir (Join-Path $env:TEMP ('Wire-' + [guid]::NewGuid().ToString('N')))`。在源码仓库根目录则用 `.\examples\eprj-roundtrip.ps1`。脚本优先使用同目录程序，仓库中有多个构建时用 `-Executable` 指向要试用的程序。

提供本机磁盘上尚不存在的绝对目录，上级目录需已存在。脚本会在新建演示目录、生成工程、加线、改名和两次导出前分别询问。取消后保留已完成的步骤。再次试用时请改用新目录。若已明确同意这六步，可加 `-ConfirmWrites` 跳过询问。

最后检查 `renamed` 副本，接口页 J1.02 与 J2.01 应为 `SIG_MAIN`，扩展页 J3.02 仍为 `SIG`。物料表 `parts.csv` 和引脚连接记录 `connections.json` 位于示例目录中。

## 3. 接入支持 stdio 的 MCP 客户端

在「客户端接入」选择通用 JSON、Codex 或 VS Code，再点「复制配置片段」。通用 JSON 使用 `mcpServers`，Codex 在 `config.toml` 加入独立服务表，VS Code 在 `mcp.json` 的 `servers` 中加入服务。只合并本项，保留其他设置。片段包含本机程序路径，只交给可信客户端。

需要 AI 协助时，先展开核对说明，再点「复制给 AI 的部署说明」。这段说明不带本机路径或配置。按[本机部署步骤](docs/ai-setup.md)先预览，再确认是否写入。中控台不会代为写入客户端配置。

通用 JSON 也可按下例将 `<ABSOLUTE_EXE_PATH>` 整体替换为程序的完整路径。JSON 中的反斜杠需写成 `\\`。移动程序后请更新配置。

```json
{
  "mcpServers": {
    "exiaor-jlceda-mcp": {
      "command": "<ABSOLUTE_EXE_PATH>",
      "args": ["serve"]
    }
  }
}
```

已有服务可沿用原别名，只更新对应的 `command` 并保留 `args` 中的 `serve`。在独立目录解压不同版本，等写入完成后再切换路径。保存并重载该服务，比较本机 `check` 和客户端 `server.info` 中的版本与 `revision`。标记为 `unknown` 或未提供时无法区分同版本的提交。构建标记由编译时声明，程序来源仍需独立核对。要切回原版，可恢复原路径后再次重载，保留回执并重新查询参数。程序切换不会撤销已经写入的工程变更。客户端自行管理进程，中控台可以关闭。手动运行 `serve` 会等待协议消息。首次在客户端中按需调用以下入口，已知参数时可直接读取。

| 入口 | 客户端工具参数 |
|---|---|
| `eda_find` 查找 | `{"query":"服务版本","channel":"local"}` |
| `eda_schema` 核对单项参数及副作用 | `{"id":"server.info"}` |
| `eda_read` 核对已接入程序的名称和版本 | `{"id":"server.info","args":{}}` |
| `eda_write` 确认后写入 | 创建示例时，使用 `file.create`，将预览返回的原始 `request` 和 `plan_id` 一起放入 `args` |

终端对应 `find`、`schema`、`read`、`write`。用 `read` 或 `write` 时，`--stdin` 只接收 `args` 内的对象，管道结束后执行。用 `& $exe --help` 查看用法。

## 4. 只读核对已打开的桌面工程

在线、离线窗口都走桌面 EDA 自带的 CLI，保留当前模式。在线窗口已做实机验证，离线窗口仅做过模拟测试。先在 EDA 打开目标工程并保持窗口可见。非默认安装时，可在启动程序前将环境变量 `EXIAOR_JLCEDA_CLI` 设为可信的官方客户端可执行文件的绝对路径。

```powershell
$projectName = Read-Host '输入已打开的完整工程名'
@{project=$projectName} | ConvertTo-Json -Compress | & $exe read editor.info --stdin
```

工程名称通过标准输入传递，查询结果仍包含工程名称和 ID。核对 `project`、`project_id`、`mode` 和 `editor_version`，对外分享前移除私有信息。有重名窗口时，在「桌面工程」输入准确的工程名，点「查找同名窗口」。选择目标窗口，再用工程 UUID 确认身份。终端中可先调用 `editor.windows`，再在 `editor.info` 中指定 `window_id`。切换图纸后点击「刷新目录」。

从「桌面工程」点「查看图面」可以查看几何索引，平移或缩放不影响编辑器。点「原生画面」可查看当前画布。需要确认当前选中项时，在「桌面工程」选「选中对象」。`editor.view` 和 `editor.navigate` 会改变选区、视图或焦点，执行前请核对目标。

### 从活动图纸接线或导出

- **准备接线。** 选择「读取图页」并执行读取，点「器件与引脚清单」。读取后从器件行点「查看引脚」，读出引脚后点「记作起点」→「选择终点器件」。在另一器件的引脚行点「接到此脚」。填写网名和路径，先读 `schematic.connections`。预检通过后可以带入单条预览。只有确认写入才会修改文档。接线清单当前限单页原理图中的独立双端线路，参见[原理图操作](docs/schematic-workflows.md)。
- **导出资料。** 从「桌面工程」选择「保存与导出」并执行读取。核对活动文档和可能受影响的标签，选择需要的格式和范围，点「填写导出表单」→「选择输出文件」。指定新文件后检查参数并手动确认。部分原理图导出会让 EDA 保存待处理的修改，详见[桌面窗口与图面](docs/desktop.md)。
- **查看结果。** 检查输出路径、大小、格式及回读结果。图纸导出还应打开成品确认页数和内容。想复核用料，可选 HTML 或 JSON 核查报告，按需补入预期料号和数量。报告不提供商城实时库存或报价。

## 5. 取消、查回执和卸载

- 放弃文件预览时省略写入步骤即可。要阻止未开始且未过期的桌面变更计划，在「操作记录」核对完整 `plan_id` 后确认取消。对应的 `operation.cancel` 仅在同一本机状态目录生效，无法核验工程归属、终止执行中的操作或撤销修改。
- 桌面写入超时或结果不明时，先点「查看操作回执」，也可以用原编号查「操作记录」或调用 `eda_read` 的 `operation.status`，再用 `operation.recheck` 核对原窗口中同一活动文档的当前源码。避免重复提交。回执只反映本机记录，备份可能含私有图纸。
- 卸载前等写入结束，移除客户端中的服务配置并停止服务，关闭中控台，删除解压目录。保留自己的工程、导出物和需核对的回执。界面数据位于 `%LOCALAPPDATA%\exiaor-jlceda-mcp\webview`，回执和备份默认位于同级 `operations`。自定义 `EXIAOR_JLCEDA_STATE` 时，记录位于该目录下的 `operations`。
