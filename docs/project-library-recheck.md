# 只读核查工程库器件的创建结果

执行 [`parts.create_apply`](project-library.md) 或 [`parts.link_apply`](project-library-link.md) 后，如果创建中断、原生接口没有返回器件 ID，或者需要复核成功回执对应的资料是否仍然一致，使用 `parts.creation_status`。它查询当前桌面工程库，不改操作记录，不打开或切换文档，不补写、重放、删除或保存。宿主查询可能联网。

## 按原计划核查

也可在中控台的操作记录中查原计划，选择「复查自建器件」。按钮只预填原计划号及当前目标，核对后手动读取。图页备份缺失或修订不符时，只要操作意图、已有回执和当前目标仍可核实，就能单独查询工程库。此时无法对照备份，核查结果也不会授权续建或再次放置。

1. 用原写入的 `plan_id` 查 `operation.status`。需要同一本机状态目录中已经登记的操作意图，只有预览、已取消或记录矛盾时不能核查。
2. 用 `editor.windows` 和 `project.documents` 核对原窗口、工程和原理图页。请先在该窗口手动选中原操作使用的原理图页。若桌面窗口身份已变化，请保留原回执，勿换同名窗口尝试。
3. 用 `eda_read` 提交下列结构，替换示例值。`window_id` 可以省略，工具仍按原记录锁定窗口。

```json
{
  "id": "parts.creation_status",
  "args": {
    "project": "电源模块示例",
    "project_id": "原工程UUID",
    "page_id": "原操作的活动原理图页UUID",
    "plan_id": "原创建或关联操作的完整计划标识"
  }
}
```

## 先看原回执，再看当前证据

对于分步自建器件，`original_failure_step` 可保留[最初中断环节](project-library.md#区分中断位置和保存结果)。例如 `save_response` 表示当时未获明确的保存成功答复。即使当前读到相同内容，也要保留原回执，不能重放保存或创建。旧记录、已核实的创建、单独的器件关联和缺少可信环节的回执没有此字段。

`original_state` 和 `original_phase` 表示原记录的状态和最后报告的阶段。`pending_or_unknown` 表示没有收到最终结果，`unreported` 表示没有可核实的阶段。若在 `bind_device`、`create_device` 或 `device_id_missing` 停下，即使现在查到同名对象，也不能断言上次调用创建了它。缺少器件也不能证明从未派发。

`backup_verified` 只说明原图页备份与原修订能否核实。`page_revision_matches` 单独表示当前图页是否仍与原修订一致。工程库资产不包含在图页备份内。核查期间原记录、活动页或目标证据发生变化时，不拼接前后结果。

`items` 依次列出符号、封装和器件。每项分别给出登记的 `recorded_id`、当前可定位的 `id` 和 `identity`。

| 身份值 | 如何理解 |
| --- | --- |
| `matched` | 原 ID 和名称摘要均匹配，清单内未发现重名。 |
| `name_only` | 没有登记 ID，只有同名候选。 |
| `id_changed` / `name_reused` | 另一个 ID 使用原名。前者未找到原 ID，后者原 ID 对应名称已不同。 |
| `renamed` | 原 ID 存在，名称摘要不符，未找到原名。 |
| `ambiguous` / `owner_mismatch` | 重名、标识冲突，或对象归属、类别不符。 |
| `not_found` / `unavailable` | 前者在已取得的清单中未找到，后者未能核实清单。 |
| `id_only` | 找到登记 ID，但原记录缺少独立的名称摘要，不能核实内容。 |

只使用 `project` 选择器。每次按类别读取最多 10000 项，重复 ID、超过上限或清单查询失败均不得当作空库。先按名称的精确摘要定位，再按规范化后的名称检查重名。`name_matches` 是该检查的匹配数。未登记原名文本时，只有大小写或全半角不同的名称无法凭摘要反推。不会列出无关对象或原文。

- `source=read` 说明取得了原文和几何。`empty_template` 说明原文符合空模板结构，不代表已创建有效端子，也不授权写入。`terminals=null` 表示数量未核实。器件行采用关联核对。
- `terminal_count` 是预期端子对数。`pairing` 比较当前引脚和焊盘的编号集合，保留前导零，区分同号、异号、重号和证据不足。
- 新建整套器件时，`terminal_mapping` 比较端子布局，`definition` 比较位号模板、供应商料号及符号本体尺寸。复用资产时，前者比较编号及两侧局部坐标，后者比较原符号和封装的原文与几何摘要。两种情况下，符号单位为 10 mil，封装为 mil。
- `symbol_link`、`footprint_link` 分别表示当前器件的两项声明。`association` 核对当前器件与选中对象的关联，`device_evidence=project_search` 表示只有工程清单证据，未取得独立器件详情。`get` 表示还核实了详情。
- `readback` 与原成功回执保留的整体读回摘要比较。摘要字段中 `matches`、`differs`、`unavailable`、`not_recorded` 分别表示相符、不符、证据不足、没有原始摘要。只有组合摘要时不能据此归因到某个字段或某个文件。

本次核查不会改变原回执。即使所有当前观察都相符，也不能把中断记录作为[放置器件](project-library-placement.md)的授权，不能证明关闭重开后的持久化、原理图电气正确性或实际装配可行。请先按原标识和候选标识人工核对，切勿自动重试。
