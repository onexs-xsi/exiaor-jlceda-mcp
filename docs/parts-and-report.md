# 从图上器件到选型和用料报告

下面使用 Windows PowerShell 7 和已打开的嘉立创 EDA 专业版。先在客户端切到要核对的原理图页，再在程序目录打开终端。各段共用同一个 PowerShell 窗口。库查询可能联网，读操作不会放置、替换器件或写入个人库。最后的导出单独确认，可能触发客户端保存。

## 1. 核对活动图页和图上器件

先取得可见窗口中的工程身份。同名窗口需要从 `editor.windows` 选择具体的 `window_id`，该列表本身还没有核实工程 ID。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$exe = (Get-Item -LiteralPath '.\exiaor-jlceda-mcp.exe').FullName
function Read-EdaResult([string]$Id, [hashtable]$Request) {
    $raw = $Request | ConvertTo-Json -Compress -Depth 30 | & $exe read $Id --stdin
    if ($LASTEXITCODE -ne 0) { throw "读取 $Id 失败，请检查终端错误" }
    $raw | ConvertFrom-Json -Depth 100
}
$start = @{ project = Read-Host '打开的工程全名' }
$windows = Read-EdaResult editor.windows $start
if ($windows.total -eq 0) { throw '未找到可见窗口' }
if ($windows.total -eq 1) {
    $start.window_id = $windows.items[0].window_id
} else {
    $windows.items | Format-List mode,window_id
    $start.window_id = Read-Host '目标窗口的完整 window_id'
    $start.project_id = Read-Host '目标工程已核实的 UUID'
}
$info = Read-EdaResult editor.info $start
$info | Format-List project,project_id,mode,window_id
```

确认窗口、运行模式和工程 UUID 与目标一致后再继续。先检查活动图页，确认后用该页的 ID 读取元件。若活动图页发生变化，请重新查目录。

```powershell
$target = @{ project=$info.project; project_id=$info.project_id; window_id=$info.window_id }
$directory = Read-EdaResult project.documents $target
if ($directory.active.kind -cne 'page') { throw '请切到目标原理图页，再重新查目录' }
$directory.active | Format-List name,id,parent_id
if ((Read-Host '确认是目标图页？输入 YES 继续') -cne 'YES') { throw '已停止读取' }
$page = $target + @{ page_id=$directory.active.id }
$sheet = Read-EdaResult schematic.page ($page + @{ view='components'; limit=100 })
$sheet.page
$sheet.items | Where-Object type -eq 'part' | Format-Table designator,id,supplier_id,sub_part
```

确认工程和图页后，从表格中取普通器件的原语 `id`。如果还有下一批，用原请求加 `offset=$sheet.next_offset`，并保留 `page_id`。图页原语 ID、库对象 ID、供应商料号是三个不同的标识。

```powershell
$placed = $page + @{ id = Read-Host '图上器件的 id' }
$part = Read-EdaResult parts.instance $placed
$part.references | ConvertTo-Json -Depth 8
$part.summary
(Read-EdaResult parts.instance ($placed + @{ view='numbers' })).items
```

`parts.instance` 只查当前页和工程库。用 `view=pins` 看图页引脚，`symbol_pins` 看当前符号单元的局部引脚，`pads` 看封装局部焊盘，`attributes` 看图页直接属性。前两种坐标单位为 10 mil，封装为 mil，角度为度。`available=false` 表示无法读取，不能当成零个引脚。

图页的 `Footprint` 属性可能为空，但实例 getter 仍报告封装 ID。此时 `references.footprint.association_basis` 为 `getter_only`，原始的 `page_attribute.status` 仍为 `empty` 或 `absent`。工具以实例 ID 和**当前工程库 UUID** 查询封装；返回条目的两个 ID 都匹配才填写 `project_item:{id,library_id}`，然后查询同一工程库的焊盘几何。`status=present` 表示该工程对象及几何均已读回；`getter_only` 表示页属性未证实该关联。仅有条目、未能读取几何时仍能看到 `project_item`，而 `pads` 视图不可用。

页属性和 getter 的 ID 相同显示 `page_and_getter`，仅有非空页属性显示 `page_attribute`，两个非空 ID 冲突显示 `conflicting` 并停止查询该封装，缺失或重复等无法选择时显示 `unavailable`。器件的默认封装另列于 `project_device.footprint`，不会替代实例选择。

`numbers` 按去除首尾空白的编号核对，保留前导零。`one_each` 只表示三处各一项。位置投影仅在姿态和坐标可判定时比较。多个焊盘可以合法共用一个编号。不要凭数量判断连通或装配。

若 `references.symbol.status` 或 `references.footprint.status` 为 `identity_mismatch`，返回的几何与目标对象或工程库身份不一致。`unit_unresolved` 表示无法核实所选符号单元。相应几何会留空，另一侧和图页引脚可独立核对。

## 2. 从工程库和系统库查找对象

```powershell
$libraries = Read-EdaResult parts.libraries $target
$libraries.items | Format-Table role,status,library_id
$system = $libraries.items | Where-Object { $_.role -eq 'system' -and $_.status -eq 'available' }
if (!$system.library_id) { throw '当前系统库标识不可用' }
$catalog = $target + @{ library_id=$system.library_id; asset_type='device' }
$hits = Read-EdaResult parts.assets ($catalog + @{ query='0402'; page=1; page_size=10 })
$hits.items | Format-Table id,part,model,name
$criteria = @{ supplier_id = Read-Host '要精确检索的供应商料号' }
(Read-EdaResult parts.assets ($catalog + @{ properties=$criteria })).items
```

- `query` 可查已取得标识的工程库或系统库，`asset_type` 可选 `device`、`symbol`、`footprint`、`model`。只读两类库，不枚举团队或个人库。取得库标识并不保证每个对象都可读。
- `properties` 仅用于系统器件，和 `query` 二选一。可传 `name`、`part_number`、`supplier_id`、`value`、`symbol_name`、`footprint_name`，至少一项。匹配规则由客户端决定，`part_number` 沿用原生字段含义，不能直接充当已核实的厂商型号。
- `parts.assets` 用 `page` 和 `page_size` 翻页，从 1 开始，每页 1～50 项。`may_have_more=true` 只说明本页已满。返回的 `id` 与 `library_id`、`asset_type` 一起用于 `parts.asset`。

要检查已放置器件实际使用的封装，可沿工程库查询结果前往。现场报告的库地址可能来自其他库，不能拼接成工程库地址，也不能证明最初来源。

```powershell
$ref = $part.references.footprint
if ($ref.status -eq 'present' -and $ref.id_agreement -ne $false -and
    $ref.page_attribute.status -eq 'present' -and $ref.page_attribute.id -ceq $ref.lookup_id) {
    $fp = $target + @{ library_id=$part.project_library_id; asset_type='footprint'; id=$ref.lookup_id }
    (Read-EdaResult parts.asset $fp).items
    (Read-EdaResult parts.asset ($fp + @{ view='pads' })).items
}
```

器件摘要的 `symbol`、`footprint` 和封装摘要的 `model_3d` 只有在 `status=declared` 时提供同库目标 ID。声明还需另读目标核实。查符号时先看摘要里的 `sub_parts`，多单元必须用精确的 `sub_part` 读取 `view=pins`。三维模型只提供元数据，不加载文件。

### 核对工程库器件的符号与封装

工程库选择器 `project` 与对象元数据里的归属标识可能不同。始终使用本工程 `parts.libraries` 返回的库标识。不要把工程 UUID 或团队 UUID 填作库选择器。`parts.asset` 的 `identity_evidence` 说明了资料来自哪里。

| 值 | 可以确认的范围 |
| --- | --- |
| `get` | 直接取得指定对象的详情。 |
| `project_search_and_get` | 同时核对了工程清单和详情中的标识、名称及归属。 |
| `project_search` | 只适用于工程器件摘要。直接查询没有返回对象，工程清单中该 ID 唯一。未取得独立详情。 |

后两种情况会按对象类别逐页查当前工程清单，最多 10000 项。超过上限、标识重复、工程或归属不符时停止。只看端子编号时，可在同一窗口明确请求 `parts.binding` 的 `project_geometry`，对照两次读取的引脚、焊盘编号和归属记录。前面的 `$target` 和 `$libraries` 仍须对应当前工程。

```powershell
$local = $libraries.items | Where-Object { $_.role -eq 'project' -and $_.status -eq 'available' }
if ($local.library_id -cne 'project') { throw '当前工程不能使用此几何核对方式' }
$lookup = $target + @{ library_id=$local.library_id; asset_type='device' }
$found = Read-EdaResult parts.assets ($lookup + @{ query=(Read-Host '工程库器件关键词') })
$found.items | Format-Table id,name,part
$device = Read-EdaResult parts.asset ($lookup + @{ id=(Read-Host '要核对的器件 ID') })
$device.identity_evidence
$row = $device.items[0]
if ($row.symbol.status -cne 'declared' -or $row.footprint.status -cne 'declared') {
    throw '未取得两项有效的关联声明'
}
$pair = $target + @{ library_id=$local.library_id; scope='project_geometry'
    symbol_id=$row.symbol.id; footprint_id=$row.footprint.id }
(Read-EdaResult parts.binding $pair).summary
```

多单元符号需要先读符号摘要，再将全部明确的单元名填入 `sub_parts`。几何一致只说明两次观察相符，不证明实际绑定、原始库归属或封装可装配。省略 `scope` 时使用 `project_assets`，要求元数据中的库标识直接匹配选择器。

在中控台的工程库器件摘要中，可选择上述两种只读核对方式。若同一工程窗口有活动原理图页，可以从已核对清单和详情的符号或封装摘要打开[关联器件预览表单](project-library-link.md)。此入口面向只有一个单元的普通符号和未报告模型关联的封装。表单只带入选中对象的标识与名称、工程库及窗口图页信息。另一项资产、器件名称和位号模板由你填写。打开表单不会执行预览或创建器件。

## 3. 筛选系统器件并比较两个候选

`parts.search` 接受一页关键词结果，或用 `codes` 精确列出至多 20 个不同的 C 料号。系统器件的键名依库内容而定。以下假设要筛选的电容量字段名为 `Value`，可通过 `parts.inspect` 的 `view=attributes` 核对实际键名。

```powershell
$filter = @{ key='Value'; op='within'; value='47nF..1uF' }
$screen = Read-EdaResult parts.search ($target + @{
    query='0402'; attributes=@('Value'); filters=@($filter); page_size=20
})
$screen.items | Format-Table device_id,part,model,footprint
$screen.screening | ConvertTo-Json -Depth 6
$codes = @((Read-Host '左侧 C 料号'), (Read-Host '右侧 C 料号'))
$found = Read-EdaResult parts.search ($target + @{ codes=$codes; attributes=@('Value') })
$found.items | Format-List device_id,part,name,model,footprint,spec
$found.missing
```

筛选只作用于收到的这一页或这一批料号。最多 12 条条件，全部满足才保留。`eq` 和 `contains` 按文字匹配。`gte` 检查候选下界，`lte` 检查上界，`within` 要求整个候选范围落在指定范围内，`covers` 要求候选覆盖指定值或范围。仅换算受支持的明确单位，不推断无单位值或公差。缺字段、单位不一致等情况见 `screening.not_selected`。

属性和筛选键为 1～128 个字符，区分大小写，首尾不带空格。请勿指定凭据、链接、数据手册或三维模型字段。搜索和详情只展示短文本、数值与布尔值。缺失或省略的规格在搜索结果中为 `null`，在详情属性表中跳过。`device.datasheet` 仅保留受限的 HTTPS 地址。`device.datasheet_status` 分别用 `declared_https`、`omitted`、`not_reported` 表示已声明、已省略和未报告。程序不访问链接。

从上一步实际结果各选一项，保留设备 ID 和料号。两个候选都来自系统库。

```powershell
function Select-EdaCandidate([string]$Side) {
    $selected = Read-Host "$Side 的 device_id"
    $rows = @($found.items | Where-Object { $_.device_id -ceq $selected })
    if ($rows.Count -ne 1 -or $rows[0].part -cnotmatch '^C[0-9]+$') { throw '请核对候选和料号' }
    $choice = @{ device_id=$selected; expected_part=$rows[0].part }
    $detail = Read-EdaResult parts.inspect ($target + $choice)
    if ($detail.device.sub_parts.Count -gt 1) {
        $detail.device.sub_parts | Out-Host
        $choice.sub_part = Read-Host '要比较的精确单元名'
        $detail = Read-EdaResult parts.inspect ($target + $choice)
    }
    $detail.device | Format-List selected_sub_part,symbol_geometry_status,footprint_geometry_status | Out-Host
    return $choice
}
$pair = $target + @{
    left = Select-EdaCandidate '左侧'
    right = Select-EdaCandidate '右侧'
    attributes = @('Value')
}
$comparison = Read-EdaResult parts.compare $pair
$comparison.summary | ConvertTo-Json -Depth 8
(Read-EdaResult parts.compare ($pair + @{ view='specs' })).items
(Read-EdaResult parts.compare ($pair + @{ view='terminals' })).items | ConvertTo-Json -Depth 8
```

多单元符号先从 `device.sub_parts` 选择唯一的 `sub_part`。详情中 `symbol_geometry_status` 和 `footprint_geometry_status` 分别描述符号和封装。只有 `present` 时才有对应几何。`unit_required` 表示还需选择单元，`unit_unresolved` 表示几何回传的单元缺失或不符。只有一个单元或未声明单元时，允许宿主省略单元名。多单元几何无法核实时，放置预览也会停止。

`specs` 比较至多 12 个明确指定的标量属性，兼容量纲用十进制范围对照。仅报告值相同不表示器件性能等同。`terminals` 比较所选符号单元与整个封装的局部字段，重号或身份不明确时不强行配对。数量和规格之外可查看 `left.datasheet`、`right.datasheet`，仅展示库中声明的受限 HTTPS 地址，未读取手册正文，也未核实库存、价格、最小采购量或可替换性。要对照图上实例和一个候选，可查 `& $exe schema schematic.substitution`。

`parts.instance`、`parts.asset` 和 `parts.compare` 的明细都用 `offset`、`limit` 和结果 `next_offset`。保留同一目标和选项，`next_offset` 为 `null` 时停止。每次请求重新读取，不能当成冻结的库快照。

## 4. 核实保存范围并输出一份报告

**生成报告会请求原生网表，可能保存客户端的待保存修改。** 请先核对活动图页、相关标签和所有待保存内容。单独保存的 `can_save` 与导出范围的 `can_confirm_export_scope` 含义不同。导出使用 `scope_id`，不提交保存计划。

```powershell
$scope = Read-EdaResult editor.save_scope ($target + @{ document_id=$page.page_id })
$scope.active
$scope.open_documents | Format-Table kind,name,id,active
$scope.related_documents | Format-Table kind,name,id
if (!$scope.can_confirm_export_scope -or $scope.active.kind -ne 'page' -or
    $scope.active.id -cne $page.page_id) { throw '活动页或保存范围无法确认' }
$dest = Join-Path $env:TEMP ('用料核对-' + [guid]::NewGuid().ToString('N') + '.html')
$report = $page + @{
    schematic_id=$sheet.page.schematic_id; confirmed_scope=$scope.scope_id
    format='html'; output=$dest
}
$report.output
```

如果需要对照预期清单，可以在执行前加入以下可选字段。数量允许为 0。最多 500 条，按区分大小写的供应商料号去重。厂商型号和封装可省略，填写时逐字对照。只想看实际用量时，跳过本段。

```powershell
$report.expected = @(@{
    supplier_part = Read-Host '清单中的供应商料号'
    quantity = [uint32](Read-Host '预期数量')
})
```

请再次确认目标和保存影响。仅在明确允许客户端可能保存相关修改时执行下一段。

```powershell
if ((Read-Host '确认可能保存待处理修改并写出报告？输入 YES 继续') -ceq 'YES') {
    $receipt = $report | ConvertTo-Json -Depth 12 -Compress |
        & $exe write schematic.report --stdin | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$receipt.verified -or $receipt.output -cne $dest -or
        (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -ine $receipt.sha256) {
        throw '未核实输出，请先检查客户端和目标文件，不要重复执行'
    }
    $receipt.output
    $receipt.summary
    $receipt.save_effect
}
```

将 `format` 和新文件后缀同时改成 `json` 可输出结构化报告。报告仅创建一份新文件，上限 32 MiB。原生网表在内存中处理，上限 10 MiB，不会另存副本。导出后 `sha256` 对应报告，`netlist_sha256` 对应生成报告所用的原生网表。`verified` 只说明文件读回一致，`host_saved=null` 表示实际保存结果未知。

报告以活动页所在原理图为上下文。网表可能跨页，也可能省略未转入 PCB 的器件。`page_ids` 是上下文清单，`coverage_verified=false` 表示未证明每一页均被纳入。用量只统计明确加入 BOM 的记录。相同料号出现多组、加入标志不明或规格缺失时，须结合 `bom`、`expectations` 和 `findings` 复核。未列入预期清单的器件不会被判错。

## 桌面原理图的原生导出

若需要原生文件，改用 `schematic.export`。每次只指定一个尚不存在的绝对文件路径。

`page_id` 指向当前活动页。指定 `schematic_id` 可防止同一图页被移到另一个原理图后仍继续导出。先在客户端核对活动标签，再决定需要哪种范围。

| 目标 | 格式与范围 | 保存影响 |
| --- | --- | --- |
| 原生网表 | `json`，原理图上下文 | 先获取并核对 `confirmed_scope` |
| 图纸 | `pdf`、`svg`，或明确指定 `scope=page`、`scope=schematic` 的 `png` | 同样先核对范围。PDF 依赖客户端提供相应接口 |
| 原生 BOM | `csv`、`xlsx`，原理图上下文 | 不传 `confirmed_scope`，不据此断言客户端未保存 |
| 默认图像 | `png` 且省略 `scope` | 不传 `confirmed_scope`，图页覆盖由客户端决定 |

PDF 或 SVG 省略 `scope` 时默认当前页。希望导出整个原理图时显式传 `scope=schematic`。这会请求宿主按全部图页合并生成一份文件。若接口缺失，或返回多文件压缩包，调用会停止，不自动换格式、改成单页或解包。CSV、XLSX 和 JSON 都不能限定单页。

`verified=true` 指文件读回一致，格式检查的深度取决于文件类型。可对照 `scope` 与 `scope_basis` 看本次使用的接口范围。整图的 `page_ids` 是原理图清单，`coverage_verified=false` 表示各页的实际覆盖还需人工核对。CSV 的 `format_check.check=text_encoding_only` 表示仅取得文本证据，保留原有列名和编码，无逐条物料比对。

本机输出失败和宿主保存是两件事。接口调用已开始却未返回文件、输出格式不符或生成后同名路径被占用，均可能伴随原生保存。若收到 `verify_failed`，文件已经发布，先到目标位置检查。若收到 `output_exists`，本次没有覆盖已有目标。

切换标签、图纸变化或写出中断后，先检查客户端、原回执和目标文件。需要新导出时，重新查询保存范围并使用新路径。
