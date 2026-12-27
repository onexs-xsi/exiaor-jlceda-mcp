# 同层总线扇出预检

`pcb.route_bundle` 为 3～8 条不同网络生成方向一致的同层总线路径。适合排针、连接器或两列焊盘之间的平行走线与错位扇出。每条线均需给出两个准确的器件焊盘、板上绝对中心坐标及线宽，坐标和距离均用 mil。可先用 `pcb.inspect` 的 `pad_links` 核实实例 ID、器件归属、编号和网络。

```json
{
  "project": "<工程名称>",
  "project_id": "<工程 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "layer": 1,
  "axis": "x",
  "bend": "diagonal45",
  "min_lane_gap_mil": 6,
  "min_foreign_copper_gap_mil": 5,
  "min_outline_gap_mil": 8,
  "lanes": [
    {"net":"D0","line_width":4,"start":{"x":0,"y":0},"end":{"x":100,"y":8},
     "start_pad":{"component_id":"<U>","pad_id":"<U 的第一个完整焊盘 ID>"},
     "end_pad":{"component_id":"<V>","pad_id":"<V 的第一个完整焊盘 ID>"}},
    {"net":"D1","line_width":4,"start":{"x":0,"y":25},"end":{"x":100,"y":37},
     "start_pad":{"component_id":"<U>","pad_id":"<U 的第二个完整焊盘 ID>"},
     "end_pad":{"component_id":"<V>","pad_id":"<V 的第二个完整焊盘 ID>"}},
    {"net":"D2","line_width":4,"start":{"x":0,"y":50},"end":{"x":100,"y":66},
     "start_pad":{"component_id":"<U>","pad_id":"<U 的第三个完整焊盘 ID>"},
     "end_pad":{"component_id":"<V>","pad_id":"<V 的第三个完整焊盘 ID>"}}
  ]
}
```

用实际焊盘中心和 ID 替换示例。`axis:"x"` 时，起点与终点各按 Y 排列，两端顺序须同为递增或同为递减；`axis:"y"` 时按 X 排列。所有线路沿主轴同向前进。支持不同线宽、错位端点和负向前进。`bend:"orthogonal"` 使用垂直于主轴的折转，`diagonal45` 使用 45° 折转，横向偏移不能超过可用的轴向距离。重号焊盘、同名或仅大小写不同的网、顺序交叉、换层和未核实的焊盘不提供交接。

## 读取草稿

可选 `station_choice` 指定共同折转窗口的相对位置，沿线路前进方向计。可填 `middle`（中点）、`first_quarter`（前四分之一）或 `last_quarter`（后四分之一）。例如只在中部存在现板铜阻挡时，可把原请求加上 `"station_choice":"first_quarter"` 重新预检。指定位置时最多比较七种阶梯错位，省略时最多比较 21 种。共线直行的线路没有折点。

工具只在有限的共同折转窗口中选择，依次尝试中部或四分点，并尝试正、负阶梯错位。最多 21 个位置组合；重合草稿仅比较一次。所有线路的**每一对**都按各自线宽、铜边距离和接触关系比较，间距取 `min_lane_gap_mil` 与 `min_foreign_copper_gap_mil` 中较大的值。要求为零也禁止铜边相触。尚无满足模板时，能生成草稿就保留最少冲突的草稿和冲突对；没有共同窗口则直接说明。

选中的一份草稿通过 `pcb.route` 逐条核对真实板上的两端焊盘、层、网络、已有铜和板框，并绑定同一工程、窗口、标签和板源修订。草稿若被板上障碍挡住，工具会停下，不遍历其他障碍绕路。两端焊盘须属于所选层、同网且可核实；坐标网格为 0.001 mil。板边距离从铜边算至已核实的板框中心线。

- `lanes[].points` 和 `planar_length_mil` 给出各条中心线的绝对折点与平面长度。`board_state`、`issues`、`reported_board_relations` 和 `minimum_reported_outline_gap_mil` 来自本次单线观测，最后一项可以为空。每个问题步骤最多列出三个阻塞接触样例和三个异网铜净距样例；未知包络不会被当作已经量得的实际铜间距。
- `spacing.pairs[]` 为全部线路对，列出索引、最近线段对、名义铜边间距和未满足的段对数。`planning.requested_station_choice` 为显式选择，省略输入时为空。`planning.station_choice` 为选中位置，`stagger_mil` 表示相邻线路折转站位沿前进方向的有符号错位，`stations_mil` 是每条线路在主轴上的绝对位置；直线项为空。
- `ready` 给出一个 `next.id="pcb.route"`，其 `lane_index` 指向首条未完成线路。原样提交 `next.args`，其中的 `expected_revision` 让单线复核检查总线初次核实的整板修订。修订相同才可接着预览、确认。每做一步，将经回执核实的实际图元 ID 按顺序补入对应 `lanes[i].completed_ids`，用原参数重新核对整组。
- `board_preflight_not_ready` 或 `bundle_spacing_not_met` 都不提供下步。`complete` 表示给定步骤及前缀 ID 在当前板面可核对。本工具不修改、不保存、不运行 DRC，也未验证时延、阻抗、制造规则或等长。

已有线路落板时，请保留原参数和所有已核实的 `completed_ids`。若明确更换折转位置，只有已绑定图元的网络、层、线宽及两个端点仍与新模板逐段一致时才会给出交接。第一个 ID 的线路若实际走到了中点，就不能用同一 ID 认领只走到四分之一的新线段。
