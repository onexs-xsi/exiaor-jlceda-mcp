# 桌面操作中断后，核对原理图、PCB 与工程目录

成组修改可能只执行了一部分。例如移动带线器件时，器件位置已变，第二条线仍在原处。遇到超时、保存失败或不确定的回执，先暂停后续写入，保留原窗口和图页。**不要重发原计划，也不要根据已确认的步骤数直接跳到下一项。**

## 先查回执，再查现场

以下 PowerShell 7 示例从程序目录运行。使用原操作的完整计划编号。遗失编号时可先用 `operation.history` 按已核实的工程 UUID 翻查本机记录。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = (Get-Item -LiteralPath '.\exiaor-jlceda-mcp.exe').FullName
$plan = Read-Host '原计划编号'
$reply = @{plan_id=$plan} | ConvertTo-Json -Compress | & $exe read operation.status --stdin
if ($LASTEXITCODE -ne 0) { throw '无法取得本机回执' }
$receipt = $reply | ConvertFrom-Json -AsHashtable -Depth 60
$receipt | Select-Object state,backup_verified,recovery
$receipt.intent | Select-Object operation,project_id,page_id,pcb_id,window_id
```

`operation.status` 不访问编辑器。核对工程、窗口和图纸身份，确认原图页或 PCB 仍在同一窗口的活动标签中，再执行第二段。`operation.recheck` 只读当前文档，不会切换标签。若窗口或备份无法核实，请先查看[窗口与保存说明](desktop.md)。

```powershell
$intent = $receipt.intent
$document = if ($intent.document_type -eq 'pcb') { $intent.pcb_id } else { $intent.page_id }
if (!$receipt.backup_verified -or !$document) { throw '缺少可信备份或图纸标识' }
$request = @{
  project = Read-Host '原窗口中的完整工程名'
  project_id = $intent.project_id
  document_id = $document
  plan_id = $plan
}
if ($intent.window_id) { $request.window_id = $intent.window_id }
$reply = $request | ConvertTo-Json -Compress | & $exe read operation.recheck --stdin
if ($LASTEXITCODE -ne 0) { throw '未能核实活动文档，请检查错误信息' }
$live = $reply | ConvertFrom-Json -AsHashtable -Depth 60
$live | Select-Object recorded_state,recorded_saved,source_relation,tab_matches,observed_at
if ($null -ne $live.structure_evidence) {
  $live.structure_evidence | Format-List
} elseif ($null -ne $live.pcb_evidence) {
  $live.pcb_evidence | Format-List
} elseif ($null -ne $live.removal_evidence) {
  $live.removal_evidence | Format-List
} elseif ($null -ne $live.replacement_evidence) {
  $live.replacement_evidence | Format-List
} elseif ($null -eq $live.item_evidence) {
  Write-Warning '没有逐项证据，请按整页修订和原计划核查'
} else {
  $live.item_evidence.counts
  $live.item_evidence.items | Format-Table id,kind,relation,styles,before_observed,content_matches_target -Wrap
}
```

## 核对 PCB 图元、覆铜和网络记录

先回到原窗口中的目标 PCB。用上面的命令读取 `operation.status`、`operation.recheck`，检查 `$live.document.id`、`$live.tab_matches` 与 `$live.pcb_evidence`。PCB 保存计划不包含单个图元，仍以整板修订和保存范围为准。

| 观察项 | 能确认什么 |
| --- | --- |
| `target_id`、`id_source`、`record_type` | 优先使用变更前记录的确切 ID。新增图元只能使用回执给出的 ID。缺少标识、类型不唯一或计划与回执冲突时，不能按位置、外观或名称猜测。 |
| `target_relation` | 对照目标原语的板源记录。若有明确的层号，另列 `target_layer_before` 和 `target_layer_current`。层号缺失不能推断原语不在板上。 |
| `derived_relation` | 按覆铜边界标识对照关联的 `POURED` 记录。边界不变时，生成的填充仍可能变化。 |
| `net_relation` | 只对计划中有依据的网络副作用，核对默认 `NET` 和 `RULE_SELECTOR` 记录。删除最后一个过孔后，网络有可能仍被保留。 |
| `other_records_unchanged` | 除已定位目标和已识别附带范围外，其余记录的内容与顺序是否相同。`ticket_renumbering_only` 为真时，`other_renumbered` 是仅改变顺序编号的条数。 |

`added` 表示仅当前存在，`removed` 表示仅备份中存在。`changed`、`unchanged` 描述双方都有的记录，`absent_both` 表示两边均未找到。`unverified` 表示证据不足，先查看 `reason`。不适用或未记录的字段可为空。旧回执缺少计划中的目标或网络信息时，只比较能确切定位的范围。

例如重铺后返回 `unknown`，若目标仍为 `unchanged` 而关联填充为 `added`，只能说明当前板源中出现了这组填充。请在 `pcb.inspect` 的 `copper`、`net_objects` 等视图和原生 DRC 中另行核对。不要仅凭两份源记录推断原操作成功、参数正确、导体连通或已经保存。复核不会修改工程或原回执。

## 新增或改名后核对工程目录

对 `add_board`、`add_schematic`、`add_pcb` 及对应的 `rename_board`、`rename_schematic`、`rename_pcb`，请先手动回到操作前作为备份锚点的活动图页或 PCB。把 `document_id` 设为 `intent.page_id` 或 `intent.pcb_id`，其他参数照上例。复核需要同一工程、原窗口、匹配的备份摘要和修订。两次目录读取须一致，当前文档归属与目录须相符。活动标签或目录读取期间发生变化时，先核对当前窗口和文档。

`source_relation` 比较锚点的图纸正文。改了器件所在逻辑板的名称，图页正文仍可能原样保留。请另看 `structure_evidence`。这里的目录摘要覆盖逻辑板、原理图、PCB 和图页的类型、标识、名称、解析出的父级及复用标记，按标识排序。摘要不检查图页顺序、器件内容或其他图纸的落盘状态。

| `relation` | 当前可以核对的事实 |
| --- | --- |
| `matches_recorded_after` | 目标、请求名称、关联结构及完整目录可与当时核实的读取结果逐项对应。 |
| `matches_requested_delta` | 缺少可核实的操作后目录摘要。目前精确目标及其结构变化符合请求，反向计算可还原操作前的完整目录摘要。 |
| `matches_before` | 改名前目录摘要与原名均相符。 |
| `target_missing` | 目录中没有该精确目标 ID。 |
| `links_changed` | 已记录的父级逻辑板、关联原理图或 PCB 绑定与当前不符。 |
| `name_differs` | 找到了相同 ID 和类型，当前名称与请求不一致。 |
| `inventory_changed` | 目标名称相符，目录中还存在超出请求范围或无法分离的差异。 |
| `unverified` | 查看 `reason`。例如新增回执缺少新对象 ID、身份冲突、类型改变、复用、锚点归属变动或回执证据冲突。 |

- `target_id_source` 取 `intent`（改名）、`result`（新增）、`missing` 或 `conflict`。新增时即使只有一个同名对象，也不会据此选择目标。`target_present` 和 `type_matches` 分别比较身份及类型。`matches_requested_name` 和 `matches_previous_name` 区分请求名称与旧名，按原字符串精确核对。
- `links_match_recorded` 比较所属逻辑板及同组原理图和 PCB 的身份，`anchor_parent_matches` 比较锚点的父级归属。`reuse_detected` 提示当前关联对象带有复用标记。`added_pages_match` 只比对已核实新增回执中记载的默认页数量。旧记录没有单独的绑定摘要时，仅在其他证据足以核实时给出对应结论。空值表示证据不足或该项不适用。
- `inventory_relation` 比较整个目录与操作前、已核实操作后的摘要。`isolated_delta` 将改名目标在内存中换回旧名，或排除精确 ID 对应的新增对象及其同组默认文档与图页，再核对操作前摘要。这个比较不修改图纸。新的本机意图只补充归属摘要，无需保存相邻文档名称。
- 结构复核只观察当前目录，活动文档不会自动切换。核对相同也无法证明差异由该计划产生或宿主已保存。`partial`、`unknown` 及缺结果的原记录保留原样。不要按这些现象重复新增、改名或自动补偿。

## 重连后核查关联保存

仅对 `save_pages`，先用 `editor.windows`、`editor.info` 和 `project.documents` 核实当前窗口、原工程 UUID 与父原理图 UUID。在上文的 `operation.recheck` 参数中明确提供当前 `window_id`、父原理图的 `save_schematic_id` 和当前活动页的 `document_id`。后者必须是原主图页或 `intent.related_pages` 中的一页。缺少此选项时仍按原窗口、原主图页核对。

每次只对照当前页的备份，检查整组图页仍属于该原理图。`sheet_evidence.current_page_order` 是当前顺序，备份列表按访问次序排列。旧回执没有父标识时 `parent_recorded=false`。关联页没有独立的保存后修订，不套用主图页的结果。新回执可在 `result.transport_error` 查看调用错误码，`dispatched=null` 表示未取得派发状态。重连后即使所有页都与备份相同，也无法据此确认上次保存或同步是否成功。不要重新发送原计划。

如果出现传输错误，请把 `transport_error` 和 `transport_stage` 一起看。阶段只描述程序观察到的进度，不能替代宿主派发与保存的证据。

| `transport_stage` | 观察到的情况 |
|---|---|
| `not_attempted` | 未能启动本次调用，可能在工程或窗口核对时已停止 |
| `no_confirmed_reply` | 已启动调用进程，未取得可核对的答复，不能据此判断是否已经写入 |
| `reply_unbound` | 收到含数据的答复，但未能确认它与目标窗口及工程的绑定，未采用答复内容 |
| `null` 或缺失 | 无额外传输阶段信息。旧回执可能缺少该字段，仍需核对其他证据 |

关联页保存还会在调用前估算主图页与关联图页一起返回的 UTF-8 JSON 大小。超过 15 MiB 时返回 `page_reply_too_large`，不请求保存。最后一次身份核对耗尽预留时间时，`precondition_deadline` 表示派发前停止。`readback_deadline`、`readback_limit` 表示保存请求之后的复核未完成。即使 `host_accepted=true`，也不能据此判定所有页面已经持久化。

## 逐项结果怎样看

`source_relation` 比较整份图页源记录。`item_evidence` 只比较下表列出的字段。`items` 保留目标清单顺序，`counts` 按四种 `relation` 统计。

| 关系 | 当前观察 |
| --- | --- |
| `matches_target` | 选定字段与预览目标一致 |
| `matches_before` | 选定字段与操作前一致，不能排除曾修改后又还原 |
| `other` | 能读到明确的字段，但与两种状态都不同 |
| `unknown` | 图元缺失、类型不符、属性有歧义，或无法可靠解析当前记录 |

| 操作 | 列表中的 `kind` 与比对范围 |
| --- | --- |
| `renumber_parts` | `designator` 按器件 ID 核对唯一位号属性的身份和值。原记录中明确的空值只按空值核对，无法还原占位符文字。 |
| `rename_net` | `wire_net` 和 `marker_net` 分别按导线 ID 和已声明的网络标记 ID 核对唯一直接 NET 属性的身份和值。 |
| `adjust_annotations` | `annotation` 采用属性自身 ID，核对父对象、属性名、值、位置、转角与键值显隐。 |
| `move_connected_part` | 首项 `part_pose` 核对位置、角度和镜像。其余 `wire_path` 逐条核对网名和线段。 |
| `reroute_wire` | `wire_path` 核对网名和完整线段集合。忽略线段次序和方向，保留每个分段点。 |
| `update_graphics` | `text` 核对位置、转角、内容和指定的样式。`arc` 按顺序核对起点、弧上参考点和终点。`rectangle` 核对左上角与宽高，`circle` 核对圆心与半径，`polygon` 核对有序顶点。 |

文字的 `styles` 只列出请求中明确指定的样式，包括字号 `font_size`、粗体 `bold`、斜体 `italic` 和下划线 `underline`。同一行的 `content_matches_target` 单独核对文字内容，未指定新文字时应保持原内容。指定样式在当前源记录中缺失或无法识别时，整项为 `unknown`，不会按默认字号或未加粗推算。

若操作前缺少任一指定样式的明确读数，`before_observed=false`。此时只有当前完整字段都符合目标才报告 `matches_target`，其他情况均为 `unknown`。未请求样式的文字和旧记录沿用位置、转角及内容比对，不提供上述三个附加字段。

坐标按编辑器每单位 10 mil 比对，图页源记录的 Y 方向相反。角度单位为度。这里只核对本次目标的指定字段，不能判断电气连通、未列出的图元、未指定样式或跨页影响。改线后还需按实际任务核对引脚接触、网表和规则。即使全部匹配目标，也不能推断执行者、保存结果或持久化状态。复查不会更新原回执、回滚、补写或解锁原计划。

## 删除后读回中断时怎样核对

单个普通器件 `remove_part` 或独立文字 `remove_text` 可查 `removal_evidence`。先看 `id_source`。新记录按派发前 `intent.removal_manifest` 绑定的原语 ID 核对（`intent`）。早期记录仅有 `result.primitive_id` 时标为 `result`，还要在已核实的操作前备份中找到唯一且类型、归属相符的对象。器件还需能核对直属的器件、符号、唯一 ID 和位号属性。不会用同一料号、相似文字或“恰好少了一个对象”推测目标。

核对刚放置的器件时，源记录里的 `Designator` 可以显式为 `null`，前提是同一器件的 `Unique ID` 显式为空字符串。两项均要求唯一且有 `value` 字段。已分配唯一 ID、字段缺失、重复或只有空白时，不能用临时位号补全。数量只统计源记录中的直属属性，忽略客户端虚拟属性。

| `relation` | 原图页当前源记录与备份的关系 |
| --- | --- |
| `removed_only` | 原目标及直属属性 ID 均已不在，未发现其他直接归属引用。其余记录内容与次序原样保留。 |
| `removed_with_ticket_compaction` | 同样未见残留，旁侧记录只发生与删除范围相符的连续 ticket 压号。 |
| `target_present` | 当前仍有记录使用原目标 ID。即使对象重建或 ID 被复用，也不能据此判断从未删除。 |
| `residual` | 原目标 ID 已消失，仍有原直属属性 ID 或对这组 ID 的归属引用。 |
| `neighbors_changed` | 未见上述残留，但其他记录、顺序、图页元数据或编号的差异超出可核实范围。 |
| `unverified` | 见 `reason`。包括缺少 ID（`id_source=missing`）、记录互相矛盾（`conflict`）、备份中类型或归属不符、重复键或重复 ID 等。此时空值表示无法核实。 |

- `before_records` 和 `current_records` 统计图页正文记录。`target_present` 只看目标 ID。`direct_attributes_before` 和 `direct_attributes_remaining` 分别统计原直属属性 ID 数及其中仍存在的数量，改挂或复用原 ID 也计入残留。`current_direct_attributes` 统计当前指向目标的直属属性，包含新 ID。`residual_references` 另计原范围外通过父级、线组或单元字段指向原范围的记录数。
- `neighbors_unchanged=true` 表示逐行核对旁侧记录一致。`ticket_compaction_only=true` 要求两份正文都从 1 开始连续编号，保留项身份、类型、顺序及正文原样，变号的记录头只有类型、ID 和 ticket。`renumbered_records` 给出压号的记录数。仅删除时为 0，无法确定时为空。比较忽略图页头的客户端、更新时间和版本字段，保留未知字段，记录正文按原始 JSON 字节比较。
- 这些字段只描述两次快照的可见差异。即使只少了目标和直属属性，也不能确认执行者、是否调用过保存、是否已经落盘或同步。原回执的 `unknown` 仍保留，继续编辑前请人工复核当前图页与宿主保存状态。

## 换件后原语 ID 变了怎么办

`replace_part` 可能重建器件及其局部引脚。原回执的 `source_accepted=true` 仅表示编辑器接受了请求。按上例复核，查看 `replacement_evidence`。工具在原窗口的活动页内按原 Unique ID 与位号查找唯一实例，再在同一活动标签、同一修订下核对当前器件和导线。不会打开其他图页或访问器件库。

- `primitive_id` 是此次定位的实例 ID。`recorded_id_matches` 对照原回执返回的实例 ID，原回执未记录这个 ID 时为 `null`。原 ID 被占用且另有新实例、位号冲突或身份不明时，查看 `reason`，不要按相同料号猜测实例。
- `part_relation` 只比较料号。`target_fields_match` 核对目标库标识、器件名、符号名，以及预览时有值的单元、厂商和型号。`original_device_matches` 比较图页内的器件 ID。`placement_matches` 比较位置、旋转、镜像、封装名、加入 BOM 和转 PCB 标志。
- `pins_match` 比较针号和图页坐标。`contacts_match` 比较每个针号直接接触的导线 ID、网名及线段。`contact_count` 按引脚与线段的接触次数计数。`routes_match` 另核对这些线的完整路径、标签、远端引脚和标记。目标件自身引脚允许重建局部 ID。没有接线时可核实为零次，无法核实时为 `null`。

`relation=matches_target` 表示观察到目标料号与相应字段、本地器件 ID 已变化、放置与引脚及接触证据仍一致。`matches_before` 要求原实例 ID、原器件 ID、原单元及上述操作前字段仍匹配。已观察到差异时可能为 `other`，证据不足时为 `unknown`。图页内的器件 ID 不能直接证明系统库器件 UUID，因此 `system_device_id_verified=false`。请另行复核自定义属性、网表和 PCB 关联。当前内容不能证明换件由原任务执行、保存已成功或内容已持久化。

新换件记录在 `changed_placement_fields` 中逐项列出变化的位置、角度、镜像、BOM 标志、PCB 标志与封装字段。空列表表示这七项都与原始观察一致，缺少逐字段记录时为 `null`。分支接线的 `wire_path` 比较分接点分段后的全部线段及网名，仍须另行复核目标引脚与网表。

## 本机记录范围

支持的操作在执行前可将 `intent.item_manifest` 写入本机操作记录。清单至多 48 KiB、64 项，仅含格式版本、操作名、原语 ID、固定类型及操作前和目标字段的 SHA-256 指纹。清单不含图纸正文、路径或拟写文字。原有备份仍包含图纸，操作目录应妥善保管。

较早的回执、不支持的操作、无法完整识别目标或清单超限时，`item_evidence` 可能为 `null`。这表示缺少可用的逐项证据，不能按零项变更处理。通过文档身份核查后，若当前图页正文有重复 JSON 键或重复原语 ID，则无法安全区分对象，清单各项均记为 `unknown`。

换件使用单独的 `intent.replacement_manifest`，仅保留原语 ID、版本、核对字段的选择标志和指纹。无此记录时 `replacement_evidence` 为 `null`，仍可比较整页修订。上述复核均不修改原回执。

删除使用单独的 `intent.removal_manifest`，仅含操作类型和目标原语 ID。`removal_evidence` 只返回来源、关系、计数及判断标志，省略图页内容、原语 ID、属性值和文字。其他操作的该字段为 `null`。
