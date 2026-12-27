# 核对工程库已有符号与封装的编号

在当前桌面工程内用 `parts.binding` 检查一套元件符号的所有分部，核对同库某个封装里有没有一一对应的焊盘。可在创建自定义器件前发现漏号、重复编号和缺少的证据。操作只读，不创建库条目，不替换或放置器件。

## 选定对象

沿用[器件库查询示例](parts-and-report.md)里的 `$target` 和 `Read-EdaResult`。先从 `parts.libraries` 选择 `role=project`、`status=available` 的唯一一项。用该 `library_id` 分别以 `asset_type=symbol`、`asset_type=footprint` 调用 `parts.assets`，从结果选择精确 `id`。可先用 `parts.asset` 的摘要视图确认符号类型、分部名称和封装。这里接受同一工程库中的普通元件符号和封装，名称、料号和图上图元 ID 不能代替两个库对象的 ID。

```powershell
$libs = Read-EdaResult parts.libraries $target
$localLib = @($libs.items | Where-Object { $_.role -eq 'project' -and $_.status -eq 'available' })
if ($localLib.Count -ne 1) { throw '需要唯一可用的工程库' }
$library = $target + @{ library_id=$localLib[0].library_id }
$symbol = Read-Host '工程库中已核对的符号 ID'
$footprint = Read-Host '同库已核对的封装 ID'
$asset = Read-EdaResult parts.asset ($library + @{ asset_type='symbol'; id=$symbol })
$asset.items[0] | Format-List id,symbol_type,sub_parts,sub_parts_truncated
$request = $library + @{ symbol_id=$symbol; footprint_id=$footprint; limit=20 }
if ($asset.items[0].sub_parts.Count -gt 1) {
    $request.sub_parts = @($asset.items[0].sub_parts)
}
$binding = Read-EdaResult parts.binding $request
$binding.status
$binding.summary | ConvertTo-Json -Depth 6
$binding.items | Format-Table number,status,pin_count,pad_count
```

显式指定多分部符号的全部 `sub_parts`，用宿主返回的实际名称，不能只传当前所用单元。顺序可不同，返回索引始终按宿主声明顺序。单一分部可省略，不具名的默认单元返回空名称列表，索引仍为 0。每次最多 32 个分部、合计 4096 个引脚和 10000 个焊盘，超出会停止。若工程库不可用、身份或类型不符、分部回传不完整、无法取得几何，则整个请求失败。不会换库按名称猜测。

## 核对结果

### 工程几何与元数据归属

默认 `scope=project_assets` 要求符号与封装的元数据都报告指定工程库。某些工程中，桌面将当前工程库标记为 `project`，而按精确 ID 获取的元数据报告另一个库 UUID。若只想了解当前工程数据中的端子编号，可显式选用 `scope=project_geometry`。先从 `parts.libraries` 确认工程库当前确实返回 `library_id=project`，并准备精确的符号、封装 ID 和多分部名称清单。

```powershell
if ($library.library_id -ne 'project') { throw '当前工程未提供 project 标记' }
$geometry = Read-EdaResult parts.binding ($request + @{scope='project_geometry'})
$geometry | Select-Object scope,status,observation_count,association_verified
$geometry.metadata | Format-List symbol_library_match,footprint_library_match
```

此模式只向当前工程查询这两个 ID，两次读取已声明的全部分部和封装端子。元数据类型或 UUID 不符、几何明确报告别的库，以及两次编号证据不一致，都会停止查询。几何接口可以省略库 ID。`metadata.symbol_library_match` 和 `metadata.footprint_library_match` 分别表示该对象的元数据库 ID 与工程库标记是否相同。即使两者都是 `false`，也可能在工程数据里读到完整的编号对应。`association_verified=false` 表示本查询未核实器件实际使用这对库对象，也未确立跨库来源关系。

### 阅读编号差异

先看 `status`。只有非空、全部分部都有引脚、所有编号各对应一脚一焊盘且原生标识可用、没有需单列条目时才是 `matched`。`conflict` 表示至少一个编号缺失或多重对应。`unknown` 表示尚无确定冲突且缺少证明，例如几何为空、编号缺失或需人工判断机械孔用途。再看 `summary.states` 和 `items`。

| 行状态 | 核对方法 |
| --- | --- |
| `matched` | 按原编号精确匹配。字母区分大小写，`01` 和 `1` 分开。各分部共用一套编号。 |
| `missing_pin`、`missing_pad` | 已读范围内只有焊盘或只有引脚。当另一侧有编号不明确的对象或缺少几何证据时，此项降为 `unknown`。 |
| `multiple_pins`、`multiple_pads`、`multiple_both` | 对应编号存在多条记录。检查多分部共用电源脚、多焊盘同号等设计意图，程序不强制合并。 |
| `unnumbered_pin`、`unnumbered_pad`、`invalid_pin`、`invalid_pad` | 空号、不能确认的编号单列。不会把空编号当成 0。 |
| `compound_pin`、`compound_pad` | 带分隔符或疑似数字范围的编号单列，不拆号配对。 |
| `mechanical_candidate` | 普通焊盘有正孔径或有效槽孔尺寸，且明确未镀。只提示机械孔候选，不能证明用途。 |
| `test_pad`、`marker`、`unknown_pad`、`unknown` | 测试点、标记点、类型或孔信息不明、证据不全等需单独核对。 |

`summary` 统计全部结果，`matched`、`conflicts` 和 `unknown` 以清单行计数。端子总数看 `pins`、`pads` 和 `pins_by_unit`。每行 `pins` 与 `pads` 各展示最多 4 项，`omitted_pins`、`omitted_pads` 表示其余数量。端子的 `index` 是该分部或封装原生数组中的零起始位置，`unit` 是分部索引。引脚 ID 在各分部内独立看待，焊盘 ID 在封装内查重。核实重复项时，用 `parts.asset` 的 `view=pins` 和 `view=pads` 查看全部端子。

`offset` 从 0 开始，`limit` 默认 20、最大 100。下一页可带回摘要，防止将已变化的编号关系拼进上次清单。

```powershell
if ($null -ne $binding.next_offset) {
    $request.offset = $binding.next_offset
    $request.expected_mapping_sha256 = $binding.mapping_sha256
    $binding = Read-EdaResult parts.binding $request
    $binding.items | Format-Table number,status,pin_count,pad_count
}
```

遇到 `binding_changed` 请从第一页重新核对。续页时保留原请求的 `scope`。摘要覆盖实际窗口与工程、读取范围、对象与元数据归属、几何是否明确报告工程库、分部声明，以及端子序号、标识、编号与分类。它不覆盖全部文档、引脚功能、焊盘落点或尺寸。每次请求会重读，摘要相同也不能证明宿主有锁或资料从未变过。最后仍须核对引脚定义、机械适配和实际电气要求。
