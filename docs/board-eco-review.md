# 整板变更前后复核

在中控台使用[工程变更分步引导](board-eco-workflow.md)可以在原理图与 PCB 之间保留本次复核的采集标识。

`board.eco_review` 把同一份原理图采集与两次 PCB 观察对照。适合先留下清单，逐项核对位号和焊盘网络，或在编辑器里手工处理，再看哪些观察仍在、哪些发生变化。此读取只在本机保存短期基线，不修改或保存设计，也不会打开导入对话框。

## 先建立基线

1. 在桌面工程目录核对窗口、工程 UUID、逻辑板 UUID、父原理图、图页和 PCB。手动激活该原理图页，运行 `board.capture_schematic`。保留返回的 `capture_id`、`captured_at` 和 `expires_at`。 需要[复查工程库封装定义](board-change-list.md#复查当前工程库中的封装)时在首次和再次采集都传 `check_project_footprints: true`。两次采集的选项和证据必须一致。
2. 在同一窗口手动切到该逻辑板的 PCB。已有 `board.compare_netlist` 结果时，可点“建立整板复核基线”。这个入口仅预填只读请求，清除器件、网络、类别、状态筛选和旧页码。首次提交会重新读 PCB。
3. 用 `eda_read` 调用以下请求。请将示例名称、编号和标记替换为实际精确值。用于 `board.eco_review` 的直接参数是 `args` 内的对象。

```json
{
  "id": "board.eco_review",
  "args": {
    "project": "示例工程",
    "project_id": "<工程 UUID>",
    "board_id": "<逻辑板 UUID>",
    "pcb_id": "<PCB UUID>",
    "capture_id": "<刚才的原理图采集编号>",
    "limit": 20
  }
}
```

可选的 `window_id` 要与采集时的窗口相同。首次请求省略 `baseline_id` 和 `expected_snapshot`，从第 0 项开始。返回 `baseline_created:true`、`baseline_id`、`baseline_snapshot_id`、`snapshot_id`。第一次的两个快照相同，明细都是基线行。保留这个基线编号，后续每次都显式传回它。省略会建立另一份基线。

## 空白 PCB 与拟新增器件

空板先核对 PADS 文件中的器件表是否存在。表中没有器件时仍可对照原理图，已识别的新增候选会出现在 `component_add_candidate` 行。板上没有对应器件可供核对，另看 `summary.new_component_terminals`，该统计基于全部新增候选，不受当前页影响。

| 字段 | 怎样核对 |
|---|---|
| `candidates`、`unverified_components` | 新增候选件数和其中端子资料不足的件数。一件有多个问题也只计一次。 |
| `missing_inventories`、`empty_inventories` | 缺少引脚清单和清单为空的器件数。无引脚的机械件请在原理图核实用途。 |
| `pin_observations`、`invalid_numbers`、`duplicate_number_rows` | 引脚条数、无效编号条数和同一器件的重复编号条数。重复从第二次出现起计，`01` 与 `1` 分开。 |
| `unknown_nets`、`explicit_unassigned` | 网络资料缺失或只有空白的条数，以及明确空字符串的条数。明确空网可参与清点，实际连接仍须另查。 |

当 `summary.gaps` 包含 `new_component_terminals_unverified` 时，先核实这些引脚再采集。若为 `schematic_inventory_empty`，本次采集没有纳入器件，请检查原理图、父图和采集范围。两种情况均保留当前清单，均不能启动整板导入。

## 多原理图工程先看哪些项

当 `summary.schematic_coverage.scope` 为 `single_page_parent_inventory_verified` 时，程序已对唯一父图的单页器件和脚号完成独立核对。此时不再将工程中还有其他原理图计为一条器件缺失提示。基线仍保留 `schematic_inventory_only`，因为当前网表没有独立证明跨原理图电气范围。该结果不能用于请求原生整板导入。

`summary.parent_count` 只统计本逻辑板下的父原理图。即使同板仅有一份父图，工程内其他原理图也可能使采集限于已加载父图中按位号与 UID 唯一匹配的子集。中控台会分别列出同板父图、器件配对、网表未纳入项、板端器件表与端子证据。若 `summary.change_scope.subset_only` 为真，范围提示本身不表示漏件。跨库封装即使编号和两次元数据核对都吻合，仍不能证明几何、版本或来源关联相同。证据不足项的数量不能直接当作需要修改的器件数。

当前清单含相应记录时，可点击“重查位号候选”“重查歧义项”或“重查跨库封装”。这会预填 [`board.compare_netlist` 的精确筛选](board-change-list.md)，保留原窗口、工程、逻辑板、PCB 和 `capture_id`。手动读取时从第一页重新观察当前板，不带入 `baseline_id` 和复核快照，不改变已有基线。按钮依据 `summary` 的全部当前记录显示，不受当前页限制，也不包含仅在旧基线中出现的项。

只有重查后明确允许逐件预检的位号候选才可带入单件表单。仍需核对具体器件、原位号与新位号并单独确认。筛选不改变整板导入要求。

## 处理后重新对照

用原来的 `baseline_id` 复核时，先看 `target_observations`。它只统计基线里的变更候选，包含所有分页。首次建立基线时没有第二次观察，此字段为 `null`。

| 字段 | 含义 |
| --- | --- |
| `matches` | 在当前板上读到与目标一致的字段 |
| `unchanged` | 仍是基线值，或仍未观察到拟新增器件 |
| `differs` | 有独立证据表明当前值与目标不符，且与基线不同 |
| `unverified` | 身份、封装、端子或其他证据不足，无法可靠判断 |

原候选行中的 `target_observation` 给出状态、原因及可确认的当前值。新增器件在唯一定位后还会列出 `terminals`，分别统计目标引脚总数、相符、不同、未核实和板上多出的编号。若某个器件不再出现，不能仅凭未找到就确认删除成功。

例如，基线要求将 01 脚从网络 A 改到 B，当前却读到 C。原行会标为 `disappeared`，新观察可另列为 `added`。目标统计只计原候选一次，结果为 `differs`。这里核实的是板上当前字段，不能证明由哪次操作写入、已经保存或布线符合要求。原始操作回执和整板导入条件保持不变。

保持原窗口、工程、逻辑板、标签及原理图采集不变。若原理图本身已修改，先重新采集、重新建立基线。以下查询重新读取活动 PCB，以原始基线为对照。重新复核请省略快照号，避免把预期中的板面变化误当作翻页时发生的漂移。

```json
{
  "id": "board.eco_review",
  "args": {
    "project": "示例工程",
    "project_id": "<工程 UUID>",
    "board_id": "<逻辑板 UUID>",
    "pcb_id": "<PCB UUID>",
    "capture_id": "<原采集编号>",
    "baseline_id": "<首次复核的基线编号>",
    "offset": 0,
    "limit": 20
  }
}
```

- `baseline_summary` 是基线的状态、分类和范围统计，`summary` 为当前全部观察。当前器件、网络组和端子证据见 `summary.change_scope`，缺失或歧义见 `summary.gaps`。候选、歧义和未知都保留。零候选需要结合证据缺口阅读。
- `transitions.remaining` 为两次仍见的相同记录数，`added` 为本次新增的观察，`disappeared` 为本次未见的基线记录。顺序无关，重复行按相同证据出现的份数计算。项目身份、位号或证据变弱，可能使原行消失并产生另一行。统计按公开证据行计算，部分冲突仅展示有限样本。
- `items[].transition` 给出每一行的归属。明细共用变更清单的器件、封装引用、编号、原理图值、板值与证据。旧值和本次值各字段的语义详见[变更清单](board-change-list.md)。`total` 为对照明细数，包含本次未见的行。当前仍可观察的行数为 `summary.total`。
- `pcb_source_changed` 比较板源修订，`observation_changed` 还覆盖当前网表证据、焊盘分配、封装引用及目标绑定。板源相同，其他证据仍可能有变化。
- `next_offset` 非空时，沿用本次响应的 `baseline_id`，将 `offset` 设为 `next_offset`，`expected_snapshot` 填本次返回的 `snapshot_id`，保持相同 `limit`。快照同时绑定基线编号和本次观察。每页重新核对活动 PCB。板源或观察有变化，去掉旧快照，从第 0 项重新复核。不要拼接两份快照的行。

## 证据与有效期

原理图网表采集有效 15 分钟，PCB 基线同时到期。基线只留在本机私有状态目录，包含结构化 PCB 观察、器件及端子标识、网络名、封装引用、时间和绑定摘要。基线缓存不存 PCB 文档原文。最多 16 份有效基线，每份序列化投影至多 3 MiB。过期后拒绝使用，后续建立或访问基线时清理已验证的过期记录。任一侧完整变更明细超过 8192 项，或两次明细合计超过 24 MiB 时，改用 `board.compare_netlist` 的 `view=changes` 分页阅读单次清单。

切换工程、换板、重新打开标签、父图归属改变或原理图采集过期时，请重新核对并建立新基线。不要用同名工程、同名板或一份新采集替代旧编号。

需要[整板原生导入预检](board-eco-native.md)时，确认基线仍与当前观察一致、只有一个父图、至少有一个候选且 `summary.gaps` 为空。请先核对所有分页，再点“带入整板导入预检”。该按钮只带入原有身份和快照。用户仍需在基线建立之后回到原理图同一页独立采集，使新 `captured_at` 大于 `baseline_at`，再手动切回原 PCB，填写新的 `schematic_recheck_capture_id`。原 `capture_id` 保持不变。提交预检只读，后续执行需单独核对及明确确认。

两次清单采用同一份较早的原理图证据。读取 PCB 时无法据此确认原理图仍处于采集时状态。原生网表、放置器件、明确脚号与焊盘、网名、焊盘归属及封装引用只能支持所示范围的差异观察。终端网络声明一致不能证明铜线已接通，封装引用相同也不能证明几何相同。清单不会代表宿主实际导入项、保存结果、器件装配意图或电气验收。对一个位号或焊盘网络有明确需求时，请先执行[单项变更预检](board-eco.md)并单独确认。
