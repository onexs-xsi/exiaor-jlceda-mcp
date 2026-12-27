# 同页批量换件

## 先对照同一候选

用 `eda_read` 调用 `schematic.substitution_batch`。从当前图页取得精确的器件 ID 和位号，从 `parts.search` 的同一条结果取得器件 ID 和料号。系统库查询可能联网。可选的 `expected_revision` 用于固定图页修订。

```json
{"id":"schematic.substitution_batch","args":{"project":"示例电源板","project_id":"<工程 ID>","page_id":"<活动页 ID>","device_id":"<候选 ID>","expected_part":"C12345","targets":[{"id":"<第一项 ID>","designator":"R1"},{"id":"<第二项 ID>","designator":"R2"}]}}
```

每次按顺序检查 2 至 24 个目标。`items` 中的 `for_preview` 表示已观察到换件前提，`incompatible` 标出明确冲突，`unknown` 标出缺失证据。请查看 `reason`。多单元候选即便指定 `sub_part` 也不能交给原生换件。此步不生成写入计划。

只有全部目标符合且已核实页面保存范围，才会给出 `groups`。`indices` 按输入清单从 0 起计。每组含 2 至 6 个目标，保留原顺序。比如 7 项会分成 5 项和 2 项。各组的 `preview` 都以同一份原始修订为依据。选择其中一组带入下方预览，明确确认后再执行。改动图页后，重新取得剩余目标的预检结果，不能依次重播旧分组。编号、接点和封装证据不能替代手册与电气检查。

预检共用一次候选读取和一份活动页连接清单。若同一原理图的其他图页超过 24 张，或其数量乘以目标数超过 48，可能出现 `sibling_check_limit`。遇到 `inspection_budget`，请减少目标数并重新读取。`save_scope_unverified` 表示未核实保存范围，可用 `editor.save_scope` 查看关联标签后重新预检。

## 逐组预览和执行

要把活动原理图页上 2 到 6 个已放置的单元件换成同一款系统库器件，可用 `schematic.preview` 的 `replace_parts`。每项都要列出图元 ID、位号和当前供应商编号。程序按输入顺序逐件替换，全部读回后才请求一次页面保存。若只换一件，仍使用 `replace_part`。

**先处理同页其他待保存的编辑。** 原生替换要求显式 `save:true`，保存范围包括该页的全部待保存内容。宿主可能重置实例属性。批量操作没有事务回滚，任何一步中断都可能留下已改变但尚未保存的器件。请暂停人工编辑，核对位号、属性、网络、PCB 关联及 BOM 后再继续。

## 从现有器件开始

1. 用 `editor.windows`、`editor.info`、`project.documents` 核对窗口、工程及活动原理图页。同名工程请明确传入 `window_id`。
2. 用 `schematic.page` 查看器件和引脚，记录每个目标的原始 ID、准确位号与当前供应商编号。取得页面 `revision` 后可将它作为 `expected_revision` 传入。库搜索返回的器件 ID 不能替代已放置的图元 ID。
3. 用 `parts.search`、`parts.inspect` 确认目标器件的 `device_id`、供应商编号、符号及封装。用 `schematic.substitution` 查看单件详情，或用 `schematic.substitution_batch` 按清单核对。结合资料表判断电气特性。
4. 在一次预览中列出完整范围。下面是 `schematic.preview` 使用的参数结构，示例身份、编号和位号均要换成此次读取的真实值。

```json
{
  "project": "<当前工程名>",
  "project_id": "<工程 ID>",
  "page_id": "<当前原理图页 ID>",
  "save": true,
  "change": {
    "kind": "replace_parts",
    "device_id": "<候选系统器件 ID>",
    "expected_part": "C300",
    "targets": [
      {"id": "<第一件的图元 ID>", "designator": "R1", "current_part": "C100"},
      {"id": "<第二件的图元 ID>", "designator": "R2", "current_part": "C200"}
    ]
  }
}
```

`targets` 逐项精确匹配，不能通配或自动按同型号扩大范围。原图元 ID 和位号均须唯一。供应商编号由大写 C 和数字组成，每项原编号都要与目标不同，原件之间可同料也可不同料。请求的 `device_id` 和 `expected_part` 只填一次。

## 核对整份计划

先查看 `before.candidate` 的物料编号、库身份、型号、封装及引脚编号，再逐行查看 `before.targets` 中的 `instance`、`contacts` 和 `routes`。核对原位号和唯一身份、方向、镜像、BOM 与转 PCB 标志、引脚编号和实际坐标，以及接触线段、完整线形、网络名与远端端子。查看 `save_evidence` 和同图其他页的核对范围。预检时若无法核实来源、候选或任一目标，整批都不会开始。

- 只接受原生接口能唯一定位的普通器件。名称歧义、未编号位号、锁定对象、禁连脚、引脚堆叠、不能核对的导线分支或重叠均可能阻止预览。涉及同一原理图的其他页时，还会核实原器件和符号的单元数及其他图页的同位号情况，最多检查 24 张兄弟图页。
- 候选须为可唯一解析的单单元器件。每个原件都要匹配封装名称，并按其所在位置、旋转和镜像逐脚比对编号和投影坐标。封装名称相同不能证明焊盘、极性、额定参数、电气功能或实物相同。
- 核对后再明确确认整份计划。十分钟内用 `schematic.apply` 提交预览原样的 `request` 和 `plan_id`。执行前重新核对整批，每件都按准确图元 ID 派发。前一件的本地图元 ID 和引脚 ID 可能被宿主重建，只有读回确认的原位置、脚号和端点才可带入下一步核对。保存前后再次检查所有目标及关联导线。
- 页面规模、系统库响应和关联图页数量都会影响耗时。单次宿主调用有时限，程序会提前停止派发，为读回保留时间。需要减少范围时先检查回执和现状，重新读取后只为尚需处理的目标做新预览。

## 怎样判断执行到了哪一件

先看整体 `state`、`verified`、`saved` 和 `phase`，再按顺序核对 `replacement_steps`。每行含原图元 `previous_primitive_id`、位号 `designator`、回报图元 `primitive_id`、原生应答 `source_accepted` 与该步状态。新旧图元 ID 可能相同。`planned_steps` 是目标总数，`confirmed_steps` 只统计按顺序完成即时读回的前缀。

| 步骤状态 | 证据 |
| --- | --- |
| `confirmed` | 当步在活动图页完成读回。后续保存及保存后观察可能仍失败 |
| `rejected` | 宿主明确拒绝该步，已停止 |
| `unknown` | 派发或读回无法证实。即使 `source_accepted:true` 也需复查目标 |
| `not_attempted` | 当次脚本没有向宿主提交这一项 |

只有整体 `verified:true` 表示所有步骤读回、宿主保存应答和保存后页面核对均通过，云端或磁盘持久化没有独立证据。`state:"unknown"` 可能伴随部分完成，`saved:null` 表示没有可靠的保存结论。若程序未收到可绑定的回复，整份清单可能全为 `unknown`，此时确认数 0 不能证明没有修改。

**中断后禁止自动重放。** 用同一完整计划号查 `operation.status` 和原窗口的活动页，核对现有位号、器件编号、连接情况与保存状态。可用 `operation.recheck` 对照当前页修订和备份；它不替代逐件现场核对。没有完整回执时保留原工程、备份和计划号，手动确认已执行范围。不要假设已回滚、已提交磁盘或尚未开始。
