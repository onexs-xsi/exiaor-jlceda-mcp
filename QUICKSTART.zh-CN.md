# Windows 便携包快速上手

无需安装桌面 EDA 即可完成本机自检和单页工程示例。

## 1. 解压并自检

把整个压缩包解压到固定目录，保留随包声明。双击 `exiaor-jlceda-mcp.exe`，在「客户端接入」查看「本机自检」。可点「重新自检」复查。通过表示本机程序能启动自己的 `serve` 子进程，完成握手、列出四个入口、读取版本并正常退出。外部客户端和桌面 EDA 的连接请分别按下文核对。

中控台需要 Microsoft Edge WebView2 运行时。如果双击没有打开界面，可在程序目录打开 **PowerShell 7**，运行以下命令。

```powershell
.\exiaor-jlceda-mcp.exe console
```

下面的终端示例在同一个 PowerShell 7 窗口按顺序执行。先设置当前窗口的 UTF-8 输入输出，核对本机服务版本。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = (Get-Item -LiteralPath '.\exiaor-jlceda-mcp.exe').FullName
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
if ($LASTEXITCODE -ne 0 -or !$plan.plan_id) { throw '预览失败，请先查看错误。' }
$plan.request | ConvertTo-Json -Depth 10
```

核对输出目录和图页。确认要创建后，请在十分钟内执行第二段。程序会写出新工程，从磁盘回读并比对摘要。成功时可看到 `True` 和图页记录。若中断，请先检查新目录，保留可能未写完的文件。

```powershell
$inputData = @{ request = $plan.request; plan_id = $plan.plan_id }
$created = $inputData | ConvertTo-Json -Depth 10 -Compress | & $exe write file.create --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$created.verified) { throw '写出未核实，请检查目标目录。' }
$view = @{ path = $created.output_dir; view = 'documents'; doc_type = 'SCH_PAGE' }
$check = $view | ConvertTo-Json -Compress | & $exe read file.inspect --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$check.project.sha256) { throw '回读失败，请核对工程入口。' }
$check.project.sha256 -eq $created.output_sha256
$check.items
```

示例生成一张带文字的原理图页。摘要一致表示文件核验通过。如果希望保留这个示例，请将 `$dest` 指向长期保存的新目录再做预览。桌面导入和电气连通仍需另行验证。

## 3. 接入支持 stdio 的 MCP 客户端

在「客户端接入」点「复制完整配置」，将服务项合并到可信客户端的配置，保留已有服务。也可按下例将 `<ABSOLUTE_EXE_PATH>` 整体替换为程序的完整路径。JSON 中的反斜杠需写成 `\\`。移动程序后请更新配置。

```json
{
  "mcpServers": {
    "local-eda": {
      "command": "<ABSOLUTE_EXE_PATH>",
      "args": ["serve"]
    }
  }
}
```

保存并重载服务。客户端自行管理进程，中控台可以关闭。手动运行 `serve` 会等待协议消息。首次在客户端中按需调用以下入口，已知参数时可直接读取。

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

工程名称通过标准输入传递，查询结果仍包含工程名称和 ID。核对 `project`、`project_id`、`mode` 和 `editor_version`，对外分享前移除私有信息。遇到多个同名窗口时先核实目标，确保只有一个窗口匹配。也可在「桌面工程」输入完整名称读取目录。切换图纸后点击「刷新目录」。

## 5. 取消、查回执和卸载

- 放弃文件预览时省略写入步骤即可。要阻止未开始且未过期的桌面变更计划，在「操作记录」核对完整 `plan_id` 后确认取消。对应的 `operation.cancel` 仅在同一本机状态目录生效，无法核验工程归属、终止执行中的操作或撤销修改。
- 桌面写入超时或结果不明时，先点「查看操作回执」，也可以用原编号查「操作记录」或调用 `eda_read` 的 `operation.status`，再核对原文档。避免重复提交。回执只反映本机记录，备份可能含私有图纸。
- 卸载前等写入结束，移除客户端中的服务配置并停止服务，关闭中控台，删除解压目录。保留自己的工程、导出物和需核对的回执。界面数据位于 `%LOCALAPPDATA%\exiaor-jlceda-mcp\webview`，回执和备份默认位于同级 `operations`。自定义 `EXIAOR_JLCEDA_STATE` 时，记录位于该目录下的 `operations`。
