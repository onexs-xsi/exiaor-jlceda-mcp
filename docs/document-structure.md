# 在当前桌面工程内新建和改名

用 `project.structure_preview` 检查当前工程和拟更改的对象。确认后，把返回的 `request` 和 `plan_id` 原样交给 `project.structure_apply`。每份计划只处理一个目标。这里的板是工程树里把原理图和 PCB 关联起来的容器。改板名时工具只请求板改名，若发现子文档也改名则无法确认成功。

| `kind` | 操作 | `target_id` |
| --- | --- | --- |
| `add_board` | 新建板，核对新原理图和新 PCB 均属于它 | 省略 |
| `add_schematic` | 新建原理图，不指定所属板 | 省略 |
| `add_pcb` | 新建 PCB，不指定所属板 | 省略 |
| `rename_board` | 核对板的 UUID 和唯一原名后改名 | 板 UUID |
| `rename_schematic` | 给原理图改名 | 原理图 UUID |
| `rename_pcb` | 给 PCB 改名 | PCB UUID |

**新建可能改变活动标签。** 编辑器可能添加默认图页、关联板或配套文档。无参新建 PCB 或原理图不保证它最终游离，查看回执中的 `board_id`。这组操作不指定已有板，不迁移、删除文档或修改个人库。只想在已有原理图中增加一页，使用 `project.page_preview` 的 `add_page`。

## 从活动图纸发起

在已打开的工程中激活一张有可读源内容的图页或 PCB。当前不支持没有这类活动文档的空工程。工具不会为了备份而打开其他文档。先调用 `project.documents`，核对工程名、窗口、工程 UUID 和 `active.id`。同名窗口用 `editor.windows` 区分，再给查询补上 `window_id`。

在程序目录中运行以下 PowerShell 7 示例。第一段仅查看和预览。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = '.\exiaor-jlceda-mcp.exe'
$query = @{ project = (Read-Host '当前工程完整名称') }
$tree = $query | ConvertTo-Json -Compress | & $exe read project.documents --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$tree.active.id) { throw '请核对窗口和活动图纸' }
$tree.editor
$tree.active
$draft = @{
    project = $tree.editor.project
    project_id = $tree.editor.project_id
    window_id = $tree.editor.window_id
    document_id = $tree.active.id
    kind = 'add_pcb'
    name = '电源试验板'
}
$plan = $draft | ConvertTo-Json -Compress | & $exe read project.structure_preview --stdin | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$plan.plan_id) { throw '预览未完成' }
$plan | ConvertTo-Json -Depth 8
```

改名时，在上述预览前将 `kind` 换为对应的 `rename_*`，并给 `$draft.target_id` 赋值。ID 取自 `project.documents` 中类型匹配的 `items[].id`。可以按 `kind` 或 `parent_id` 筛选，用 `offset` 续读 `next_offset`。例如改原理图名要选 `kind=schematic` 的实体 ID。无论改哪个对象，`document_id` 始终是当前活动图纸的 ID。

名称在同类对象中须唯一，比较时考虑大小写和 Unicode 规范化差异。使用 1 至 80 个字符，避开首尾空白、结尾句点、控制字符和文件名保留标点。检测到可能关联复用模块、身份重复或上下级关系不明确时，工具会停止。

## 在当前原理图里安排图页

目录里的 `page_number` 是编辑器返回的同一原理图内的次序，从 1 开始。它和图框上手工填写的页码可能不同。`schematic_page_count` 是该原理图的总页数。这两项在筛选或分页前计算，活动图页也会带回。全工程的图页数看 `counts.pages`。

中控台「桌面工程」在活动图页旁提供「新建同级图页」「当前页改名」和「调整页序」。调整页序时可上移、下移或恢复草稿。带入预览前会重新核对目录快照。更改草稿不会写入编辑器。

从终端或 MCP 操作时，先核对活动页的 `id`、`parent_id` 和窗口。调用 `project.page_preview` 时提供工程、窗口、`page_id` 和 `schematic_id`。

- `add_page` 和 `rename_page` 使用同一原理图内唯一的 `name`。新增时会打开新标签。若命名失败，先复查目录，避免再次创建。
- `reorder_pages` 提交同一原理图的完整 `page_ids` 数组，按目标顺序排列，支持 2 至 256 页。读取时用 `project.documents` 筛选 `kind=page` 和精确的 `parent_id`。若需要续查，带入 `expected_snapshot`，直到 `next_offset` 为 `null`。只提交当前筛选命中的几页会被拒绝。
- 预览里的 `schematic_page_count` 只统计当前原理图，`project_page_count` 和 `page_count` 都统计全工程。调序时将 `previous_order` 与刚读到的顺序逐项核对。

确认后将预览的 `request` 和 `plan_id` 原样交给 `project.page_apply`。页序变化可再从目录核对。要保存图页内容，请单独[检查关联页保存范围](desktop.md)。

## 确认提交并核对

核对 `active`、`target`、`request` 和 `effects`。提交时不要切换工程、标签或编辑文档。计划有效期十分钟。下段会更改桌面工程。

```powershell
if (!( $plan.plan_id -and $plan.request )) { throw '需要有效预览' }
if ((Read-Host '确认以上操作并接受可能新增默认文档、切换标签？输入 YES') -ceq 'YES') {
    $commit = @{ request = $plan.request; plan_id = $plan.plan_id }
    $receipt = $commit | ConvertTo-Json -Depth 8 -Compress | & $exe write project.structure_apply --stdin | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$receipt.verified) {
        throw '请用原计划编号核查 operation.status 和工程树，不要重复提交'
    }
    $receipt
}
```

- `verified` 表示回读时的目标 UUID、名称、父子关系和本次允许的工程树增量一致。`target_id` 为实际目标，`board_id`、`target_schematic_id`、`target_pcb_id` 给出相关对象，缺少对应对象时为 `null`。`added_pages` 是新增图页数。`active_document_id` 和 `active_tab_changed` 记录执行后的观察。
- 提交前在本机备份活动图纸的源内容，记录工程树摘要及改名前的目标名称。备份只覆盖活动图纸，不能用于恢复整棵工程树。工具不主动保存图纸，宿主可能直接持久化工程树改动。回读未验证重开结果、图纸内容或库内符号。
- 创建和命名可能是两步。遇到 `structure_partial`、`outcome_unknown`、超时或中断，先用原 `plan_id` 读取 `operation.status`，再查 `project.documents` 里的实际名称、ID 和归属。可能已创建一个临时名称的对象。只在明确核对后另行预览改名。不要重放创建。未执行的计划可以用 `operation.cancel` 在本机作废，不能撤销已发生的变更。
