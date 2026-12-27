# 终端批量调用与单次结果保存

`batch --stdin` 按输入顺序处理 JSON Lines。每收到一个完整请求就执行、输出并刷新一行结果。可以保持标准输入打开，读完回执再决定下一步。已知能力 ID 时可直接发 `read`，无需先查找。需要 MCP 协议握手的客户端仍使用 `serve`。

## 先试只读查询

在可执行文件所在目录运行以下 PowerShell 7 示例。四步都在本地完成，无需打开 EDA。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
@(
  '{"op":"find","args":{"query":"服务版本","channel":"local","limit":1}}'
  '{"op":"schema","args":{"id":"server.info"}}'
  '{"op":"read","args":{"id":"server.info"}}'
  '{"op":"find","args":{"recent":true}}'
) | .\exiaor-jlceda-mcp.exe batch --stdin
if ($LASTEXITCODE -ne 0) { throw '批量调用已停止，请查看最后的响应。' }
```

第三行的 `result` 含程序名称和版本。第四行的 `result.items` 包含刚调用的 `server.info`。最近列表仅在本进程内为每个能力 ID 保留最后一次成功执行的操作名或格式（如适用），不缓存请求和结果。用 `offset` 接续 `next_offset`，翻阅最近列表时可一并传回 `recent_revision`。遇到 `stale_recent` 时重新查询第一页。

## 只查一种导出格式

下面三行仅查找和查看参数，无需打开工程、允许写入或先列出所有工具。

```powershell
@(
  '{"op":"find","args":{"query":"pick_place_xlsx"}}'
  '{"op":"schema","args":{"id":"pcb.export","kind":"pick_place_xlsx"}}'
  '{"op":"schema","args":{"id":"schematic.export","kind":"pdf"}}'
) | .\exiaor-jlceda-mcp.exe batch --stdin
```

当 `find` 的匹配项带有 `"selector":"format"` 时，取该项的 `id` 和 `kind` 查询 `schema`。已知两者可跳过查找。单次终端调用也可用 `.\exiaor-jlceda-mcp.exe schema pcb.export --kind pick_place_xlsx`。此用法适用于 `pcb.export`、`schematic.export`、`file.export` 和 `schematic.report`。

`schema` 的 `result.selector` 同样为 `format`，输入定义只缩小格式候选，保留目标、路径、保存确认等约束。查询不会触发导出或更新最近记录。实际执行 `write` 时，将格式传入内层 `args.format`（如 `"format":"pdf"`），不传 `kind` 或 `selector`。原理图 PDF 导出可能触发宿主保存，必须先核对 `editor.save_scope`，经用户确认后再提供 `confirmed_scope`。

## 请求与确认

每行的 `args` 与相应 MCP 工具的参数相同。执行具体能力时，能力参数放在内层 `args`，空对象可省略。

| `op` | 对应工具 | 一行请求示例 |
| --- | --- | --- |
| `find` | `eda_find` | `{"op":"find","args":{"query":"file.create","access":"write"}}` |
| `schema` | `eda_schema` | `{"op":"schema","args":{"id":"schematic.preview","kind":"save_document"}}` |
| `read` | `eda_read` | `{"op":"read","args":{"id":"server.info","args":{}}}` |
| `write` | `eda_write` | `{"op":"write","confirmed":true,"args":{"id":"file.create","args":{"request":{},"plan_id":"示意占位"}}}` |

最后一行仅展示层级，不能直接写入。默认禁止写入。仅在确实需要时使用 `batch --stdin --allow-write`，并对每次写入单独核对目标、范围和副作用，再在该行顶层给出布尔值 `"confirmed":true`。其余三种操作省略该字段。

例如新建目录工程时，先用 `file.create_preview` 指定新的绝对输出目录、原理图和图页。检查回执后，把 `result.request` 原对象与 `result.plan_id` 原字符串放入 `file.create` 的内层 `args`。批量入口不会替换占位符或串接上一步的参数。确认字段不替代能力要求的计划、工程身份或保存范围。成功结果可能包含工程内容，请谨慎保存输出。

## 跟踪长批次和核对中断位置

需要实时观察时加 `--progress`，进度事件逐行送到标准错误。需要稍后查询时加 `--journal`，指定工程目录外全新的本机绝对 `.ndjson` 文件。这两个开关可分别使用，原标准输出的 `line`、`ok`、`result` 和 `error` 结构不变。不加开关不会生成进度文件。

在程序所在的可信目录运行下面的 PowerShell 7 示例。示例只查本机服务信息，使用随机新文件名。保存进度与执行工具写入各自独立，`--journal` 不授予工具写入权限。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$journal = Join-Path $PWD.Path ("进度-" + [guid]::NewGuid().ToString("N") + ".ndjson")
@(
  '{"op":"schema","args":{"id":"server.info"}}'
  '{"op":"read","args":{"id":"server.info"}}'
) | .\exiaor-jlceda-mcp.exe batch --stdin --progress --journal $journal
$batchExit = $LASTEXITCODE
$raw = & .\exiaor-jlceda-mcp.exe batch status --journal $journal
if ($LASTEXITCODE -ne 0) { throw '未能读取批次进度，请核对原始输出。' }
$run = $raw | ConvertFrom-Json
$run
& .\exiaor-jlceda-mcp.exe batch status --journal $journal --run $run.run_id --task 1
"原批次退出码 $batchExit"
```

批次仍在运行时，也可在另一个终端以同一绝对路径调用 `batch status`。它只读取当前可见的文件前缀，不联系编辑器，不恢复操作。可用 `--run` 核对之前独立保存的 `run_id`，防止看错批次。省略 `--task` 时显示最后一条任务；指定时使用从 1 开始的原输入行号，等于标准输出的 `line`。

每条事件只含版本、随机 `run_id`、`task_id`、固定操作类别 `op`、事件名和自批次开始的 `elapsed_ms`。批次本身使用 `task_id:0`。不会记录用户输入的能力 ID、原始参数、计划编号、工程名、目录路径、回执正文或错误详情。日志路径本身可能出现在进程命令行和 Shell 历史中。请分别读取两个输出流，不要用 `2>&1` 混合完整回执和进度。

- 批次事件有 `run_started`、`run_completed` 和 `run_stopped`。开始处理有效任务前记录 `started`，启用日志时先同步该记录。只有在相应标准输出行已成功刷新后，才记录任务的最终事件。请求格式或许可在批量入口被拒绝时，只有 `rejected`，没有 `started`。
- `batch status` 成功退出只说明读到了进度。顶层 `status` 为 `completed`、`stopped` 或 `unreported`。后者说明还没看到批次终止事件，可能仍在运行、等待下一行，也可能已经中断。`completed_tasks` 是已记录成功的任务数量。`elapsed_ms` 截至最后一条已读取的事件。
- `task.status` 可能是 `completed`、`failed`、`rejected`、`unknown`、`unreported` 或 `not_reported`。写入提交给服务后，任何非成功结果都保守记为 `unknown`，即使原回复能提供更具体的原因。写入只有开始记录而无最终事件时也显示 `unknown`。其他只有开始记录的任务显示 `unreported`。没有找到所选行时显示 `not_reported`。
- `task.started` 表示是否记录了开始处理，不证明已送达宿主；`task.reported` 表示是否记录了任务最终事件。末尾不完整的行不参与判断，并以 `tail_incomplete:true` 标记。**缺少记录不能证明没有写入。** 进度不是完整回执，也不能证明来源真实。应保留原始标准输出，在原渠道核对后再作决定，不要自动重放。
- 日志上限 32 MiB，每次用新路径，不追加、不覆盖。进度流写入失败或日志空间不足时停止处理，检查 `batch_progress_interrupted` 和最后的原始响应。程序不会清理已完成的文件或已产生的修改。

## 输入限制和中断处理

- 每行一个 UTF-8 JSON 对象，键名在各自对象内唯一。允许首行 UTF-8 BOM、LF、CRLF 及无换行的最后一行。空行、注释、多行对象会中止执行。空输入直接结束。
- `find`、`schema`、`read` 每行最多 1 MiB，开启写入时 `write` 每行最多 2 MiB。按字节计入外层对象、空格、BOM 和行尾。提交预览计划时使用紧凑的 UTF-8 JSON。
- 标准输出每行包含从 1 开始的 `line`。成功返回 `{"line":1,"ok":true,"result":{…}}`，失败返回 `{"line":2,"ok":false,"error":{"code":"…","message":"…"}}`。调用方应持续读取标准输出，避免长管道同时等待写入与读取。启动参数错误和流中断写到标准错误。
- 退出码 0 表示所有已读请求执行完成，1 表示工具失败、写入未核实或输入输出中断，2 表示用法、请求格式、长度或写入许可错误。`ok` 只表示调用结果，审查发现和验证范围以 `result` 为准。
- 写入有回执但整体结果未核实时，批量调用在同一行返回 `ok:false`、`error.code="batch_write_unverified"` 和完整的 `result`，退出码为 1。单次 `write` 同样退出 1，完整回执仍在标准输出，标准错误另给 `write_unverified`。错误摘要不附带回执中的工程信息。此类操作不会记入最近成功列表。
- 单次调用的标准输入读取中断返回 `input_interrupted`，本次调用尚未派发。批量中断时，在标准错误查找 `batch_io_error`，用 `line` 定位受影响的行。`stream=stdin` 表示该行尚未派发，之前的写入可能已经完成。`stream=stdout` 时这一行可能已经执行，先查目标文件或现场回执，再决定后续操作。
- 遇到首个错误就停止，不自动重试或回滚。早先成功的写入仍然有效。遇到结果不明或响应丢失，先在原渠道核查当前状态和已完成的操作，切勿整批重放。例如 `editor.navigate` 可能已切换标签，`editor.view` 可能已清空选区。查看回执的 `phase`、`dispatched`，再用 `editor.tabs` 或 `editor.selection` 核对现场。

## 保存一次调用的完整结果

单独执行 `find`、`schema` 或 `read` 时，把 `--output` 和绝对路径放在查询词或能力 ID 之后。仅创建新文件，目录必须已存在。未指定该选项时仍直接输出原结果。`write` 与 `batch` 不接受此选项。

以下 PowerShell 7 示例把一份参数说明保存到当前目录，在本机校验哈希，再取出需要的字段。重新运行会使用新文件名。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$file = Join-Path $PWD.Path ("接线参数-" + [guid]::NewGuid().ToString("N") + ".json")
$reply = & .\exiaor-jlceda-mcp.exe schema schematic.preview --kind add_wire --output $file
if ($LASTEXITCODE -ne 0) { throw '结果未核实，请检查错误与目标文件。' }
$receipt = $reply | ConvertFrom-Json
if (!$receipt.verified -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $receipt.sha256) {
  throw '文件校验失败'
}
$saved = Get-Content -LiteralPath $file -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable -Depth 100
$saved.inputSchema
```

- `.json` 保留本次调用的完整结果，紧凑 UTF-8，最多 32 MiB。分页只保存本次返回的页，后续页须另行查询。预览的完整 `request`、`plan_id` 留在文件中。受支持的单次只读预览会在文件和回执顶层补充能力标识，供下方 `plan` 核对。提交前仍需检查目标和有效期，不能把整个预览或文件回执当作写入参数。
- 对 `read file.*`，结果文件须在本次请求指定的工程目录之外，比较时两边都要避开。预览时不能用 `--output` 占用计划新建的工程目录名，包括 `file.design_preview` 的 `project.output_dir`。
- 仅 `read editor.viewport` 另可使用 `.png`，保存所选模式的图像，最多 8 MiB、3200 万像素。程序检查图片尺寸、分块校验值和 SHA-256。原生画面可能滞后，几何模式按已观察到的图元绘制，不能凭图像确认几何正确。需要文档身份和完整捕获信息时用 `.json`。
- 成功时标准输出只给文件回执，含 `output`、`format`、`bytes`、`sha256`、`verified`。待执行的预览还带计划编号和到期时间。这里的 `verified` 仅说明文件读回一致。工具失败不发布结果，发布后校验失败应先检查目标文件。错误写入标准错误，不把原结果回送到标准输出。
- `--output` 只保存终端查询结果。要生成桌面原理图的单页图纸、合并图纸或物料表，使用 [原生导出](parts-and-report.md) 的 `output` 参数。单次 `write` 和批量写入都可能调用宿主保存。即使输出失败，也要核对编辑器中原有修改。避免用 `>` 写入计划目标，Shell 可在程序启动前截断已有文件。
- 选择受信任的本地目录，避免链接和重解析点。文件可能包含完整图纸信息、用户输入和计划参数。输出路径会出现在命令历史、进程参数及成功回执里。

## 从保存的预览提取写入参数

使用 `plan <write-id> --expect-plan <完整计划编号> --stdin` 可避免手抄、转义或重新组装请求。它只从标准输入读取一份由单次 `read --output` 保存的预览文件内容，向标准输出给出紧凑的 `{"request":{…},"plan_id":"…"}`。命令不打开路径、不调用编辑器、不提交写入、不登记计划，也不生成确认字段。

以下 PowerShell 7 示例只生成预览并取出待核对的参数。请选用可信的本地工作目录。先核对本次输出目录、预览中的页面和计划号，再执行第二段。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$stem = [guid]::NewGuid().ToString("N")
$preview = Join-Path $PWD.Path ("预览-" + $stem + ".json")
$target = Join-Path $PWD.Path ("新工程-" + $stem)
$inputJson = @{output_dir=$target;schematic='电源';pages=@(@{title='首页'})} | ConvertTo-Json -Depth 10 -Compress
$reply = $inputJson | & .\exiaor-jlceda-mcp.exe read file.create_preview --stdin --output $preview
if ($LASTEXITCODE -ne 0) { throw '预览失败，请检查错误' }
$receipt = $reply | ConvertFrom-Json
$receipt
Get-Content -LiteralPath $preview -Raw -Encoding utf8
```

```powershell
$expected = Read-Host '输入刚核对过的完整计划编号'
if (!$receipt.verified -or $expected -cne $receipt.plan_id) { throw '请核对原回执' }
$raw = Get-Content -LiteralPath $preview -Raw -Encoding utf8
if ((Get-FileHash -LiteralPath $preview -Algorithm SHA256).Hash -ne $receipt.sha256) { throw '文件已变化' }
$arguments = $raw | & .\exiaor-jlceda-mcp.exe plan file.create --expect-plan $expected --stdin
if ($LASTEXITCODE -ne 0) { throw '提取失败，请检查原预览和有效期' }
$arguments
```

**禁止将 `plan` 直接管道接入 `write`。** 请再次确认完整的 `request`、目标工程、文档、输出路径、修改及保存范围。确实要执行时，单独调用已核对的 `write <write-id> --stdin` 并传入这份紧凑 JSON。服务端还会重新核实原计划和目标。结果不明时先检查实际状态，切勿自动重放。

- 文件和短回执中的 `preview_id`、`write_id` 必须匹配下表及命令指定的写入 ID。标识可被修改，不能证明文件来源或内容真实。提取只检查格式、配对、请求类型、编号及本机时钟下的有效期，无法判断目标是否变化、计划是否已用或已取消。
- 只接受顶层 `applied:false` 的待执行预览。使用 UTF-8 原始文本，避免通过脚本反序列化再重建 JSON。文件上限 32 MiB，管道可额外带一个 LF 或 CRLF。提取的紧凑参数最多 2 MiB，单次写入还须给管道换行留出空间。
- 旧文件、未带标识的超大预览、文件回执、普通 `read` 输出、批量行、历史回执、模块与多步工作流都不能直接提取。请核对原结果，必要时重新预览。`plan` 仅作为单独命令使用，原有批处理写入仍逐项确认。
- 计划号会出现在命令行和历史中，持有它的人可能在同一状态目录取消计划。请妥善保护计划号、预览文件和提取结果。

| 单次读取 `preview_id` | 写入目标 `write_id` |
|---|---|
| `file.preview` | `file.apply` |
| `file.create_preview` | `file.create` |
| `file.design_preview` | `file.design` |
| `file.wiring_preview` | `file.wiring` |
| `file.batch_preview` | `file.batch_apply` |
| `file.board_batch_preview` | `file.board_batch_apply` |
| `file.board_preview` | `file.board_apply` |
| `schematic.preview` | `schematic.apply` |
| `pcb.preview` | `pcb.apply` |
| `project.page_preview` | `project.page_apply` |
| `editor.save_scope` | `editor.save` |
| `project.structure_preview` | `project.structure_apply` |
