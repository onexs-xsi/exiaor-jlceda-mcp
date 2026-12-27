# 桌面窗口、查看图面与保存

下文用 PowerShell 7 操作用户已在嘉立创 EDA 专业版中打开的工程。在线工程和离线工程都在当前模式下经桌面 CLI 完成。没有安装 EDA 时，可单独使用[目录工程工具](../README.md#独立读取-eprj3-目录工程)。

如使用中控台，先在「桌面工程」按完整工程名核对目录。目录右侧的操作针对上次查询时的活动文档。手动切换标签后请刷新目录。通过「打开图纸」可带入精确目标，检查参数后再确认切换。

## 诊断与反馈

使用终端时请见[手动探针、单条发送和清空](diagnostics.md)。

无需打开工程。在侧栏或「客户端接入」中进入「诊断与反馈」。进入页面不会采集环境或发送报告。诊断操作不在 MCP 工具列表内。

- **查看本机环境**　按需检查版本、构建平台、能力数量、异常记录目录和桌面 CLI 候选文件状态。不会启动 EDA。找到程序文件不代表客户端已经连接。
- **查看记录**　仅查看本程序的 Rust panic，按 UTC 小时记录，最近 14 天最多 8 条。已被程序捕获的 panic 也可能留下记录。原生故障、强制退出可能没有记录，普通工具报错也不属于这份清单。程序启动和读取记录时会尝试清理过期条目。
- **清空本机记录**　查看记录后才能选择。再次确认后清除执行时可识别的本机异常记录，包括刚产生的记录。不会删除工程、操作备份或接收端的报告。若提示部分完成，请刷新核对。

反馈时选择「预览环境报告」或其中一条异常记录，核对完整 JSON、接收地址和 SHA-256。两种报告单独处理。异常报告只含程序版本和提交标识、系统与架构、运行入口、模块、粗略位置及发生时段。报告不收集异常文字、调用栈、工程名、文件路径、图纸或命令参数。提交标识缺失时显示 `unknown`。刷新、更换目标或重新查看环境会使旧预览失效。

只有点击发送并单独确认后，程序才向 `https://exiaor.onexs.xyz/api/v1/jlceda/reports` 发送当前报告。接收端可见网络来源 IP，报告保留 90 天。发送前会重新取得本机数据并核对摘要，有变化时请重新预览。收到确认后可复制回执号。若未收到确认，接收端仍可能已经收到报告。程序不会自动重试。

临时失败时，点「复制重试信息」可保留原编号、目标与摘要。重新进入页面后，展开「恢复上次预览」，粘贴这三项组成的 JSON，点「本机核对」。只有本机仍能还原相同报告时才显示预览。请再次核对内容，是否重新发送由你决定。重试信息无法查询接收端是否已收到报告。

## 先确认窗口和工程

在程序目录打开终端。「客户端接入」页的本机自检也可以通过 `check` 运行。它在本机启动独立的 stdio 会话并验证服务，不访问 EDA。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = (Get-Item -LiteralPath '.\exiaor-jlceda-mcp.exe').FullName
& $exe check
function Read-DesktopDesign([string] $Id, [hashtable] $Arguments) {
  $json = $Arguments | ConvertTo-Json -Depth 60 -Compress
  $reply = $json | & $exe read $Id --stdin
  if ($LASTEXITCODE -ne 0) { throw "读取失败 $Id" }
  $reply | ConvertFrom-Json -Depth 80 -AsHashtable
}
$name = Read-Host '输入完整工程名'
$windows = Read-DesktopDesign 'editor.windows' @{project=$name}
$windows.items | Format-Table mode,window_id -Wrap
```

`editor.windows` 只列出同名的可见用户窗口，列表本身没有验证工程 UUID。没有匹配项时检查客户端和工程名。出现多个同名窗口时，选择已知的窗口标识，并提供已确认的工程 UUID。若只有一个匹配窗口，仍需核对下一段的工程身份。

```powershell
if ($windows.total -lt 1) { throw '没有匹配窗口' }
$target = @{project=$name}
if ($windows.total -eq 1) {
  $target.window_id = $windows.items[0].window_id
} else {
  $target.window_id = Read-Host '输入已核实的完整窗口标识'
  $target.project_id = Read-Host '输入已核实的工程 UUID'
}
$info = Read-DesktopDesign 'editor.info' $target
$info | Format-List
$target.project_id = $info.project_id
$dir = Read-DesktopDesign 'project.documents' $target
$tabs = Read-DesktopDesign 'editor.tabs' $target
$dir.active
$tabs.items | Format-Table kind,name,id,tab_id,active
```

窗口标识绑定运行模式、窗口会话和工程名。客户端重开后请重新读取。图页可以重名，识别文档请使用 `id`，识别标签请使用 `tab_id`。返回的未识别标签数量会影响保存范围。继续读取标签时，传回 `expected_revision` 和下一页的 `offset`。

如要打开已有图纸，用 `editor.navigate` 的 `open_document` 动作，带上精确的 `document_id`。只切换到已知标签用 `activate_tab`，在 `change` 内提供 `tab_id`。这是会改变界面焦点的写入请求，不修改设计。若返回 `state=unknown`，先重新查看 `editor.tabs`。下面的命令只查看动作参数。

```powershell
& $exe schema editor.navigate --kind activate_tab
& $exe schema editor.navigate --kind open_document
```

## 从坐标定位对象，按需看画面

```powershell
if (-not $tabs.active -or $tabs.active.id -cne $dir.active.id) { throw '请核实活动图纸并重读目录' }
$doc = $target + @{document_id=$tabs.active.id; tab_id=$tabs.active.tab_id}
$selection = Read-DesktopDesign 'editor.selection' $doc
$selection | Select-Object total,items,units,cursor,cursor_status
$overview = Read-DesktopDesign 'editor.map' $doc
$overview | Select-Object counts,units,extent,coverage
$items = Read-DesktopDesign 'editor.map' ($doc + @{view='objects'; query='R1'; limit=12})
$items.items | Format-Table kind,id,label,net,layer,bounds -Wrap
```

- `editor.selection` 读取原语标识。可传完整的 `previous_ids` 和 0～8000 毫秒的 `wait_ms` 等待变化。上一页的标识列表可能不完整，不能当作全部选中项。续页请传 `expected_selection`，不要再次等待。鼠标不在画布上时可能没有坐标。
- `editor.map` 默认只返回分类数量、范围和覆盖情况。`objects` 支持按对象类别、位号片段、网络名、图层及矩形范围筛选。续页保留筛选条件，用 `expected_snapshot` 传回 `snapshot_id`。`canvas` 一次返回完整的筛选几何，可能较大。
- 原理图坐标单位为 10 mil，PCB 为 mil。几何视图可能仅含器件锚点、焊盘中心和圆弧端点。查看 `coverage` 识别省略项。中控台「图面查看」支持拖动、滚轮缩放、筛选和局部对焦。点击「准备定位」只把目标带到表单。
- `editor.view` 可以清空选区、指定精确原语集合，或缩放到全图、选中项、给定区域。它属于写入入口。建议填写 `expected_ids` 核对原选区。改选可能先清空已有选择，缩放只核对原生响应。可用 `editor.selection` 再次核对选择。
- 「原生画面」读取当前活动标签的可见画布，不调整 EDA。MCP 调用 `editor.viewport` 时会收到一张 PNG 和文字摘要。终端结果含 `png_base64`，最大 8 MiB 按解码后计算，避免把整段编码粘贴到对话中。画面可能滞后于图纸内容。
- 「区域预览」可在同一工具选择 `mode: "geometry"`。它从当前标签重新读坐标，独立绘制 1600 × 1060 的 PNG。省略 `bounds` 看全图，填 `[min_x, min_y, max_x, max_y]` 查看局部。图页单位是 10 mil，PCB 是 mil。可用 `highlight_net` 高亮精确网名、`labels: false` 隐藏标注，或用 `layer` 只看明确标有该层编号的 PCB 对象。未提供的网络、未标层的图形和区域之外的对象不会被自动补全。没有命中网络时会明确提示。
- 几何图显示器件包围框或锚点、焊盘中心和可读的路径，弧线仅显示端点。请检查 `geometry.incomplete` 的缺项。图片中的文字会自动避让，未覆盖完整符号、覆铜和电气连通。需要精确位置时，用 `editor.map` 分页读取原生坐标。

### 从图面准备两个端点

在几何视图中选取可确认的引脚，点「设为起点」，再选另一脚并点「设为终点」。可先按位号或脚号筛选。两脚不同轴时选择先横或先竖，然后填写网络名，点「准备接线」。表单会带入两件器件的原语标识、引脚 ID 和原始编号。禁连脚、重号或身份不完整的端点不会出现在该操作中。

PCB 可选同网、同层、归属可核实且有编号的焊盘。确定走向、线宽后点「准备路径」。若需要过孔、更多折点或板边间距，请在路径清单中明确填写。画布虚线只表示输入，点击按钮只会打开表单。执行预览时再读活动文档。绘制后务必核对原生网表与 DRC。

## 明确保存范围

```powershell
$submittedPlan = $null
$saveTarget = $target + @{document_id=$doc.document_id; after_save='stay'}
$scope = Read-DesktopDesign 'editor.save_scope' $saveTarget
$scope | Select-Object active,can_save,after_save,related_documents,unresolved_page_tabs,unresolved_pcb_tabs
$scope.open_documents | Format-Table kind,name,id,tab_id,active
```

`editor.save_scope` 不保存。它检查活动文档源码、可识别的打开标签和潜在关联页。宿主没有提供可靠的待保存内容清单，当前页保存可能包含用户其他修改。请确认所有相关内容均可保存。遇到同一原理图打开多个关联图页、同一文档有多个标签或无法确认相关范围时，会拒绝相应的保存计划。

| `after_save` | 执行计划后的行为 |
|---|---|
| `stay` | 保存并复读当前文档，保持标签打开 |
| `reopen` | 收到保存确认且读回一致后，关闭该标签并重新打开同一文档，再次比对 |
| `close` | 完成保存与读回后仅关闭指定标签，焦点可能移动 |

换一种行为应重新读取范围。关闭和重新打开都要求能识别全部原理图和 PCB 标签。只在上一步 `can_save` 为真并已核实目标后执行下段。若为假，跳至下方的多页流程。计划十分钟内有效，使用一次。

```powershell
if (-not $scope.can_save -or -not $scope.plan_id) { throw '无法确认保存范围' }
$scope.effect
if ((Read-Host '保存将包含现有修改。核对后输入 SAVE') -ceq 'SAVE') {
  $body = @{plan_id=$scope.plan_id; request=$scope.request}
  $submittedPlan = $body.plan_id
  $body | ConvertTo-Json -Depth 60 -Compress | & $exe write editor.save --stdin
  if ($LASTEXITCODE -ne 0) { Write-Warning '请先核对回执和实际标签，勿重复执行' }
}
```

`verified`、`saved`、`closed`、`reopened` 分别描述读回、宿主应答和标签行为。重开成功只能说明该次重开读到的内容符合预期。程序不会把它视为已经独立核实磁盘或云端同步。

### 选择输出文件

在「桌面工程」核对活动文档，点「保存与导出」并执行读取。确认标签列表属于本次操作，再从结果下方的下拉框选择格式和范围。PCB 和原理图显示不同选项。选择需要确认保存范围的格式时，须核对影响并勾选，表单才会带入 `confirmed_scope`。宿主无法明确标签范围时，这些选项不可用。

点击「填写导出表单」只会带入工程、文档和格式。选择「选择输出文件」可用 Windows 对话框填入绝对路径。取消对话框会保留已有参数。请使用已存在的目录和匹配后缀的新文件名，工具拒绝覆盖。选择路径不会写文件。若改动格式或范围，请重新核对表单与保存影响，必要时从「保存与导出」重新开始。

- **原理图**支持图纸 PNG、SVG、可用的 PDF、物料 CSV 或 XLSX、网表 JSON 和[物料核查报告](parts-and-report.md)。带范围的 PNG、所有 SVG、PDF、网表和报告可能触发编辑器保存。选择整图后应另查成品中包含的图页。
- **PCB** 支持当前视口 PNG、物料表、贴片坐标及测试点报告（均可选 CSV 或 XLSX），也能导出 Gerber ZIP、装配 STEP 和 PADS 网表。具体单位与覆盖范围见[PCB 操作](pcb-workflows.md)。
- **目录文件工程**直接在工具目录选 `file.export`，无需读取编辑器保存范围。输出使用源目录之外的路径。

### 同一原理图下已打开多页

若 `can_save=false`，先查看 `single_save_blockers`、`related_documents` 和未识别标签数。符合条件时，`review_request` 会列出当前页，以及同一原理图下能核对身份的其他已开页。支持合计 2～12 个不重复的图页。这是单独的手动流程。

**在中控台操作**时，进入「桌面工程」，核对窗口和活动图页，选择「保存与导出」并手动执行读取。结果中的「可单独保存」只说明能否单独保存当前页。同一原理图的其他已开页也可能带有待保存修改。

1. 在检查结果中点「逐页核对」。逐一核对原活动页、其他关联页的名称和完整 ID。若缺少入口，检查是否有未识别的标签、重复图页或超过 12 个关联页。请勿自行删减清单。
2. 点「确认切换并核对」，确认后程序才会切换标签。核对各页标识、修订指纹和返回原页的结果。此时还没有保存。
3. 点「带入关联页保存」，在新表单检查全部可能受影响的图页。只有点「核对并保存关联页」并单独确认后，程序才会备份、请求保存并逐页复读。多页流程始终保持标签打开，即使检查范围时选择了单页关闭或重开。

计划有效期为十分钟。变更窗口、活动图页、关联标签或图纸内容后，请从「保存与导出」重新开始。保存结果不明时，通过「查看操作回执」按本次计划号核查，再刷新工程目录。不要重复提交。

**从终端执行**时，按同一范围分两次确认。

先检查全部页号、页名与窗口。确认允许切换标签后，原样传入 `review_request`。程序只在已有标签间切换，逐页读取源码并核对回到原页。中途失去焦点时先查看 `editor.tabs`。

```powershell
$review = $null
if (!$scope.review_request) { throw '当前没有可用的多页核对请求，请先查看保存范围' }
$scope.related_documents | ConvertTo-Json -Depth 8
if ((Read-Host '允许在上述图页间切换并核对？输入 REVIEW 继续') -cne 'REVIEW') { throw '已停止' }
$raw = $scope.review_request | ConvertTo-Json -Depth 10 -Compress | & $exe write editor.review_pages --stdin
if ($LASTEXITCODE -ne 0) { throw '未完成核对，请检查当前标签' }
$review = $raw | ConvertFrom-Json -Depth 20 -AsHashtable
$review.pages | ConvertTo-Json -Depth 8
$review.active_restored
```

核对 `pages` 中的文档 ID、标签和内容指纹。保留 `request` 内的 `pages_sha256` 和原始 `page_ids` 顺序。若要放弃，直接停止或用 `operation.cancel` 登记已放弃的计划。以下操作会重新逐页复核、逐页备份，向活动原理图发一次原生保存请求，随后逐页读回、核实回到原页。不会关闭标签。

```powershell
if (!$review.active_restored -or !$review.plan_id -or !$review.request.pages_sha256 -or
    $review.scope_id -cne $scope.scope_id) { throw '多页核对未完成或保存范围不同' }
if ((Read-Host '确认所有关联图页的待保存修改都可以保存？输入 SAVE 继续') -ceq 'SAVE') {
  $body = @{plan_id=$review.plan_id; request=$review.request}
  $submittedPlan = $body.plan_id
  $body | ConvertTo-Json -Depth 20 -Compress | & $exe write editor.save_pages --stdin
  if ($LASTEXITCODE -ne 0) { Write-Warning '请先核对回执和实际标签，勿重复执行' }
}
```

切换标签可能影响焦点与选区。不要在核对期间手工编辑或切页。逐页观察有先后次序，无法同时锁定整个编辑器。回执中的 `verified_pages` 只说明这些页重新读到的内容符合计划。宿主没有提供逐页独立的磁盘或云端保存证明。

## 查看排队和处理进度

打开中控台顶部的「任务」，可在原表单上查看本窗口的工具读取和写入。序号来自本机请求，可能不连续。「排队中」表示本机队列已接收，「处理中」表示已送往本机工作线程。等待时间从提交开始，处理时间从派发开始。它们都不能证明编辑器已执行操作。「已返回」仅说明收到响应，请继续查看回执、覆盖范围和具体核对结果。

读请求返回后，即使已切换页面，也能在这里查看暂存的 JSON。任务面板最多保留 32 项已结束的记录。单项结果超过 1 MiB、累计超过 4 MiB 时，过大的结果或较早的正文不再保留。原生画面、诊断和反馈内容不进入结果缓存。复制前检查是否包含本机路径、工程信息或计划编号。

「清除已结束」只清理此窗口的任务记录和暂存正文，不取消在途调用，不删除文件和操作回执。关闭窗口后任务清单不再保留。批量换料中断时，先看逐件确认数量与保存状态，再按原计划查操作回执。没有可靠结束证据的写入不得自动重试。

## 查清一笔操作的实际状态

`operation.status` 只读本机回执。上面的示例用 `$submittedPlan` 记录实际提交的计划号。单页用 `$scope.plan_id`，多页用 `$review.plan_id`。需要逐页核对时，最初的 `$scope.plan_id` 为空。写入报错后可查 `result` 中的阶段和保存应答，缺少应答不能推断保存失败。

若需要将回执与当前 EDA 内容对照，先在原窗口激活原文档，再调用 `operation.recheck`。该操作要求有可核实的原始意图和操作前备份。

```powershell
if (!$submittedPlan) { throw '没有已提交的计划号' }
$receipt = Read-DesktopDesign 'operation.status' @{plan_id=$submittedPlan}
$receipt | Select-Object state,backup_verified,recovery,result
$live = Read-DesktopDesign 'operation.recheck' ($target + @{plan_id=$submittedPlan; document_id=$doc.document_id})
$live | Select-Object recorded_state,source_relation,window_matches,tab_matches,sheet_evidence
```

`matches_before` 表示当前源码与执行前一致，操作可能曾经执行。另一种结果 `matches_recorded_after` 表示与记录的后态一致。`matches_both` 常见于纯保存。其他差异需要人工核对。新增图页、改名和排序还应核对工程目录。即使源码相同，也不能据此认定操作可以重放。复查不更新旧回执、不回滚、不补写。成组改动有目标摘要时可查看[逐项复核结果](operation-evidence.md)。多页保存的回执会核对所有备份。选中已备份的图页后，可用「带入本页只读对照」预填当前窗口、原理图与图页，再手动执行。一次对照一页，不切换标签。旧记录若缺原父图 ID，只能说明当前归属。详细步骤见[重连后的逐页复核](operation-evidence.md)。
