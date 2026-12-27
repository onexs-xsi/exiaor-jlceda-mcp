# 在一张原理图内跨页查找

`schematic.index` 在已打开的桌面工程中逐页读取同一张原理图。它不打开或切换标签，不写入，不保存。要找分散在多页的 U1、带前导零的引脚，或区分同名网络出现在哪几页，可以按下面的顺序查询。全部示例都是 `eda_read` 参数。

## 确认活动页和范围

先让一张目标原理图的图页处于活动状态。用 `project.documents` 核对 `editor.project_id`、`active.id` 和活动图页行的 `parent_id`。有同名工程时先用 `editor.windows` 取得并全程带上同一个 `window_id`。将示例中的名称和尖括号内容替换为实际值。

```json
{"id":"project.documents","args":{"project":"示例电源板","kind":"page"}}
```

```json
{"id":"schematic.index","args":{"project":"示例电源板","project_id":"<工程 UUID>","page_id":"<活动页 UUID>","schematic_id":"<父原理图 UUID>","view":"pages"}}
```

`page_id` 始终填写活动页。要缩小范围，另传 `target_page_id`，它可以是同一原理图下的其他图页 UUID。每次先看 `coverage.pages` 的状态，图页序号从 1 开始，按宿主目录顺序排列。

| 状态 | 可以据此判断的内容 |
| --- | --- |
| `included` | 两次读取的索引字段一致。零行只表示在查询范围内未见对应对象。 |
| `partial` | 区域数据可用，但本次所选的部分器件详情或引脚不完整。查看 `detail_issues`。 |
| `unavailable` | 图页名称不能唯一寻址、区域读取失败、图元标识有歧义或超过单页上限。未计入统计。 |
| `changed` | 两次观测的区域对象或所查源详情有变化。整页从本次索引排除。 |
| `not_requested` | 本次指定了另一页，未读取这页。 |

默认 `view: "summary"` 只返回汇总和覆盖，不列对象。所有视图的 `counts` 统计所查图页中可用的区域对象，先于行级筛选；`total` 是当前视图筛选后的行数。查询使用宿主区域 API，X、Y 各为 −1,000,000 到 1,000,000，每单位 10 mil（0.254 mm），角度单位为度。区域外或宿主未返回的对象不在索引内。双读只核对所查字段，不能证明整张图在某一时刻完全一致，也不确认保存状态。

## 位号、分部和引脚

```json
{"id":"schematic.index","args":{"project":"示例电源板","project_id":"<工程 UUID>","page_id":"<活动页 UUID>","schematic_id":"<父原理图 UUID>","view":"parts","designator":"U1"}}
```

`parts` 保留每一个器件图元。相同位号、相同 Device 引用和不同的明确分部名只标记为 `possible_multi_unit`。同名分部、不同器件和证据不足分别显示 `repeated_named_unit`、`different_devices`、`repeated_unresolved`。关系仅反映本次筛选后可见的实例。`single_observation` 不保证其他图页没有同位号器件。用 `page_id` 与 `component_id` 共同定位实例。

```json
{"id":"schematic.index","args":{"project":"示例电源板","project_id":"<工程 UUID>","page_id":"<活动页 UUID>","schematic_id":"<父原理图 UUID>","target_page_id":"<实例所在页 UUID>","view":"pins","component_id":"<器件图元 ID>","pin_number":"01"}}
```

`parts` 和 `pins` 可同时按 `designator`、`component_id` 精确筛选。`pin_number` 只用于 `pins`，字符串 `"01"` 与 `"1"` 不同。`pin_id` 在所属器件内识别。引脚坐标来自页面源记录，不能直接作为接线或联网证明。

只有这两个视图才按工程 UUID、父图名、页名和图元 ID 补读器件源记录。源数据可能滞后于桌面。若标识、位号或位置与区域数据不符，`detail_status` 为 `source_mismatch`，不采用这些引脚。`pin_count: null` 代表未取得可信数量。缺号或坐标不全的引脚保留已知字段并标出 `pins_incomplete`。每次最多补读前 256 个匹配实例，每个最多 10,000 个引脚。`source_budget` 表示尚有实例未补读，应缩小查询范围，增加 offset 不会扩大补读范围。

## 同名网络与端口

```json
{"id":"schematic.index","args":{"project":"示例电源板","project_id":"<工程 UUID>","page_id":"<活动页 UUID>","schematic_id":"<父原理图 UUID>","view":"nets","net":"CLK","limit":20}}
```

- `nets` 将每页完全同名的导线组、标签和网络符号分别计数。`same_name_pages` 是可用范围内出现该名称的页数。同名对象即使在同页也未必相连。
- `wires` 列宿主报告的组级名称，可能含跨页前缀，也可能是导线组保存的名称。
- `markers` 中 `NetLabel.net` 保留标签原值，包括上划线标记。通过 `parent_id` 匹配同页导线后，`wire_found` 和 `wire_net` 可供对照。`NetFlag` 是区域 API 返回的网络符号类别；仅在活动页另能核对图元身份、位置及网络名时，`marker_type` 才区分 `netport`、`netflag`、`offPageConnector`。其他页或证据不足时为 null。可用 `counts.untyped_symbols` 查看未细分数量。

这三个视图均可传 `net`，精确匹配对象自身的名称。按组名查找可能漏掉原值不同的标签，需在 `markers` 中移除该筛选再核对。`nets` 忽略空名，另两个视图不按名称筛选时保留无名对象。需要核对电气连接时请另查宿主网表。

## 续查

`limit` 为 1 至 100，默认 20。若 `next_offset` 非空，保持目标、视图与筛选不变，将其作为 `offset`，并把本次 `snapshot_id` 原样传入 `expected_snapshot`。允许更改 `limit`。每次重新读取，快照绑定窗口和工程、活动页、父图、筛选条件、覆盖和分页前的索引结果，不代表图纸修订。遇到 `index_changed` 请从头读取，移除 `expected_snapshot`，不要拼接先后的两批结果。

单次最多查询 256 个可寻址图页。单页区域对象上限 50,000，单轮区域对象或引脚累计上限各 100,000。筛选后可分页的对象最多 50,000 行，分页前结果限 10 MiB。遇到 `index_size` 或读取超时请先按目标图页拆分，再按位号或器件 ID 细查。
