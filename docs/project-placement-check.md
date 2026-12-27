# 核对工程库器件放置后的实例

[放置器件](project-library-placement.md)后，如果 `parts.place_apply` 报告 `state=unknown` 并返回 `primitive_id`，请保留原放置计划标识，在原窗口和原图页核对。**不要重复放置。** 即使当前证据完全一致，原回执也仍然保留当时的状态。

## 在原图页读取

中控台操作记录的「复查放置实例」只带入原计划和对应图页，核对后再手动读取。图页备份缺失或摘要不一致时仍可独立复查已登记的实例，文档备份对照保持关闭。需要原回执中的实例 ID，不能靠同名器件推断。复查不会再次放置，也不会改变原回执。

先用 `operation.status` 检查本机放置记录。回到放置时的桌面工程、窗口及活动原理图标签，用 `editor.windows` 和 `project.documents` 确认身份。向 `eda_read` 提交以下参数，替换工程名称和各项标识。

```json
{
  "id": "parts.placement_status",
  "args": {
    "project": "电源模块示例",
    "project_id": "工程UUID",
    "page_id": "原放置图页UUID",
    "plan_id": "parts.place_apply 的完整放置计划标识"
  }
}
```

可传 `window_id`，省略时仍限定原记录所指的窗口。核查读取已登记的 `primitive_id` 和上游 `creation_plan_id`。缺少放置实例标识或放置记录矛盾时无法定位，不会按当前选中对象、相近位置或同名器件猜测。缺少标识不能证明未放置。

## 先看实例，再看库定义

- `original_state` 和 `original_phase` 保留当时结果与阶段。`current` 仅表示当前图页上的实例与计划证据一致（`matches`）、存在明确差异（`differs`）或证据不足（`unknown`）。两次观察之间切换标签、原文或所核对证据发生变化时，会中止本次核查。
- `expected_pose`、`observed_pose`、`listed_pose`、`source_pose` 分别来自原计划、实例详情、当前页清单与图页原文。坐标统一为图页坐标，每单位 10 mil，旋转角为逆时针度数，`mirror` 表示水平镜像。
- `checks.pins` 单独核对编号和绝对坐标。先对照放置前登记的有序引脚摘要，再按完整编号逐个核对，保留前导零。新放置记录只增加一组原始行号索引。即使工程库已变化，复查时也能按唯一编号恢复约定次序，再用编号和绝对坐标逐项核对原摘要。编号 `1`、`10`、`2` 的排序差异不会造成误判。未带索引的记录仍可尝试原读取顺序和按完整编号排序。若无法恢复原始顺序和坐标，不会把当前库几何当成原计划。查看 `items` 的逐项结果及 `pin_quality`，重号、缺项、无法取得或超过 128 个端子时会限制对照。核查不判断网络连接或接点是否空闲。
- `checks.references` 分列器件、符号和封装的实例引用、名称、图页原文、原生属性与归属声明。若三个归属字段均为空串，必须同时核对实例标识、名称、原生属性、图页原文和单元证据。单元标识要能对应符号中唯一分部、分部标题及全部引脚的所属分部。封装原文缺项或空值仍会单独标出，不会据此补写库归属。
- `checks.annotation` 报告位号或唯一标识待分配、已分配、同页重复、冲突或未知。待分配的 `J?` 等模板不能作为唯一位号。`checks.flags` 核对入 BOM 与转 PCB 标记，`checks.supplier` 对照当前工程库器件的料号。
- `creation_verified` 表示能否从原创建或关联回执和备份核实上游绑定。断证时仍可查看实例和独立引脚证据。若 `checks.library_scope` 为 `ambiguous`、`id_or_name_changed` 或 `unavailable`，请检查[创建记录与当前工程库](project-library-recheck.md)，不要改用同名项。
- `checks.readback` 比较创建时的库摘要，`checks.post_library` 和 `checks.library_content` 分别对照已登记的放置后完整摘要和排除文档头及记录票号的内容摘要。缺少相应记录时为 `unknown`。库摘要变化不直接等于实例位置变化。`checks.layout` 另查端子布局或映射，`checks.definition` 对照创建时的位号模板、料号和本体尺寸，复用已有资产时则对照符号与封装的原文和几何摘要。
- `page_changed_since_before` 和 `page_matches_after` 比较当前图页修订与放置前、已验证的放置后修订。没有核实过的放置后修订时，后一项为 `null`。整页其他编辑也可能导致修订变化。

本操作不打开或切换文档，不保存、删除或重新创建任何对象。结果始终为 `record_updated=false`、`replay_authorized=false`，不能证明已持久化。
