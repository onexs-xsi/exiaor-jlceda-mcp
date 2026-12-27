# 核对同一逻辑板的待审变更

在多原理图工程中，若所选板只有一份原理图且只有一个图页，采集会核对图页原文、原生器件与网表。全部图元身份、位号、器件与符号引用、封装属性、转 PCB 标志和每个器件的脚号均满足条件时，`coverage.scope` 返回 `single_page_parent_inventory_verified`。此时可在所选父图内核对增减件，单件改号和单焊盘改网仍须分别预检。遇到多页、重号、遗漏或缺少证据时仍按已加载子集处理。此范围不证明整板电气隔离或封装几何一致。

先让原理图页处于活动状态，调用 `board.capture_schematic`，提供工程名、工程 UUID、逻辑板 UUID、父原理图 UUID 和图页 UUID。保留返回的 `capture_id`。再手动激活同一逻辑板的 PCB，在同一工程窗口读取变更清单。

```json
{
  "project": "<工程名>",
  "project_id": "<工程 UUID>",
  "board_id": "<逻辑板 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "capture_id": "<原理图捕获凭据>",
  "view": "changes",
  "change_category": "candidate",
  "change_status": "reference_change_candidate",
  "limit": 20
}
```

清单的方向是“当前 PCB 记录 → 较早捕获的原理图记录”。每行分别列出 `pcb_value`、`schematic_value` 与 `evidence`。上例只查位号差异。去掉 `change_status` 可查所有候选，再去掉 `change_category` 可同时查看歧义和证据不足项。

这两个筛选仅适用于 `view=changes`。状态名须与行的 `status` 完全一致，区分大小写。可从 `unfiltered_status_counts` 取当前清单中实际出现的键。按下表替换示例中的两个筛选字段即可换一组明细。

| 要查看的内容 | `change_category` | `change_status` |
|---|---|---|
| 逐件位号候选 | `candidate` | `reference_change_candidate` |
| 引脚网络差异 | `candidate` | `pin_net_change_candidate` |
| 跨库封装待核 | `unknown` | `footprint_namespace_differs` |
| 全部歧义项 | `ambiguous` | 省略 |

筛选取交集。还可用 `designator` 精确指定任一侧位号，或用 `net` 查带有相应网络证据的端子及板端记录。位号变更行本身不带网络，叠加网名会得到空页。空页只说明没有符合全部条件的记录。

指定状态时，结果顶层回显 `change_status`。顶层 `unfiltered_category_counts` 与 `unfiltered_status_counts` 始终是全清单统计。非首页保留原查询并传入 `offset: next_offset`、`expected_snapshot: snapshot_id`。换筛选时去掉旧快照和页码，从头读取。不要使用整板基线复核的快照号续查。

## 先看覆盖范围

`change_scope` 统计两次观察的全部结果，不随位号、网名、类别、状态或分页变化。多原理图工程只收录与已加载父图中的器件按位号和 UID 唯一核对的网表条目，此时 `schematic_subset` 为真。`schematic_omitted` 是未能归入该范围的网表条目数，可能包含其他原理图的器件。另看 `pads_part_table_present`（PCB 有无 PADS 器件表）与 `opaque_pads_part_entries`（表中未识别条目数）。

当 `part_scope_incomplete` 行的 `evidence.subset_only` 为真，该行仅提醒原理图捕获范围有限。此时未排除网表条目，PCB 器件表存在且无未识别条目。即使范围内所有器件都已配对，也不能据此认定已覆盖工程全部器件。筛选隐藏此行时仍可看 `change_scope.subset_only`。其他缺失、歧义与冲突需分别检查。

`paired_components` 是按网表明确 UID 唯一配对的器件数。`unpaired_schematic_components` 和 `unpaired_pcb_components` 分别统计两侧已收录但未配对的器件，包含身份冲突。只对配对器件统计 `terminal_evidence`。跨库行也在 `evidence.terminal_evidence` 提供该对器件的单独统计，`evidence.same_designator` 为两侧位号是否相同，缺任一位号时为 `null`。网络一致不能证实跨库封装相同。

| 端子统计 | 口径 |
|---|---|
| `number_groups` | 按器件和精确编号分组，取原理图、实物焊盘与 PADS 声明中出现的编号并集。 |
| `paired_terminals` | 同号恰有一针和一个实例焊盘的组数。仍需核对网络证据。 |
| `net_agree`、`net_differ`、`unverified` | 三者之和为 `number_groups`。依次为网名一致、满足下表改网候选条件、证据缺失或矛盾。单侧编号及重号也计入未证实。 |
| `both_empty` | 一致组中两侧明确给出空网名的数量。源映射亦须一致，允许没有 PADS 端子声明。不能由此推断铜线断开。 |
| `unknown_number_observations`、`incomplete_inventories` | 无可用编号的观察条数（不含明确的无编号安装孔）和端子清单不完整的配对器件数。缺少清单时零个编号组不代表核对通过。 |

### 定位未读到封装引用的原因

查看 `board.capture_schematic` 回执的 `footprint_diagnostics`。其中 `included` 是这次纳入的器件数，`omitted` 只记录范围无法确认的数量。`counts` 的六项之和等于 `included`。每类异常在 `examples` 最多给出四个此范围内的常规位号，缺少可展示的位号时仍统计数量。

| 结果 | 如何核对 |
| --- | --- |
| `observed` | 已读到库与封装标识。封装是否存在、定义是否相符还需另查。 |
| `uid_missing` | 网表未明确提供唯一标识。核查原理图器件与导出网表的对应关系。 |
| `identity_conflict` | 位号或唯一标识证据冲突。检查同位号是否对应不同实例。 |
| `identity_ambiguous` | 缺少唯一对应，检查重复位号、重复标识或缺项。 |
| `loaded_instance_not_found` | 在已加载实例中未命中。检查相关图页是否已加载，核实位号和标识后重采。 |
| `reference_unavailable` | 已定位实例但未取得完整封装引用。查看该实例的封装绑定。 |

两次读取的原因不一致时会省略此诊断。工具不会打开其他图页，也不会将这些提示写入采集摘要或改变整板导入条件。

## 逐项核对

### 跨库封装的两份引用

在 `footprint_namespace_differs` 行，`evidence.footprint_alias` 单独列出封装编号与库元数据的证据。先看 `same_asset_id`（封装 ID 是否完全同值，区分大小写）和 `project_marker_side`（`schematic`、`pcb` 或 `neither`，指哪一侧声明了字面值 `project`）。两侧编号相同且一侧明确指向 `project` 时，只在该侧既有的当前工程封装查询中核对编号、类型与返回的库标识。

| `metadata_state` | 可核对的内容 |
|---|---|
| `matches_other_reference` | 工程别名查询两次返回同一封装 ID、封装类型以及与另一侧声明完全相同的库标识。 |
| `owner_differs` | 两次读取均满足相同的编号、类型与稳定性检查，但返回的库标识与另一侧声明不同。 |
| `unverified` | 比较条件满足，但缺少两次可核对的元数据。例如捕获中没有此字段、读取未返回该类型，或该编号超出本次读取范围。 |
| `not_applicable` | 两侧封装编号不同，或没有一侧使用 `project` 标记。 |

前两种结果的 `metadata_observations` 为 2，其余为 `null`。全部这些行仍属 `unknown`，且 `association_verified` 为 `false`。原理图侧的数据来自捕获时刻，PCB 侧的数据来自对照时刻。此项没有比较封装几何或核实来源关系。筛选或翻页时可看 `change_scope.footprint_alias`：`pairs` 是按器件 UID 唯一配对且封装库声明不同的总对数，`same_asset_id` 统计其中封装 ID 相同的对数，另按 `project_marker_side` 和 `metadata_state` 分别计数。多个器件使用同一封装时各计一对。

### 复查当前工程库中的封装

在首次 `board.capture_schematic` 传 `check_project_footprints: true`。工具在单页父图的器件清单、位号和脚号均核实后，按封装 UUID 查询当前工程库。切到同一逻辑板的 PCB，`view: "changes"` 和 `board.eco_review` 会沿用此选项，先核对板上实例的位号、唯一标识和源文封装引用。普通对照视图不在 PCB 侧追加查询。

两侧的 `project_definitions_requested` 表示是否请求复查。`project_definitions` 统计拿到定义摘要的器件数，同一封装可对应多件器件。仅查询当前工程库，单次投影按编号排序取前 128 种封装，单份最多 2 MiB，合计 16 MiB。读取不到、超出范围或身份不明确的项不计入。封装源文只在编辑器中计算摘要，定义摘要只用于本机核对。

跨库行的 `evidence.footprint_alias.project_definition_state` 与汇总的同名计数分开呈现。只有封装 UUID 相同且两次都有工程库定义时才比较。排除记录票号和文档头更新时间等字段后，摘要相同为 `matches`，不同为 `differs`，其余为 `not_compared`。定义不同请在原图和 PCB 重新检查工程库。定义相同仅说明两个观察时刻读到的工程库内容一致。外库版本、实例几何和跨库关联仍未核实，差异继续标作 `unknown`。

### 器件和端子候选

| 候选 | 证据与解读 |
|---|---|
| `component_add_candidate` | 原理图网表有明确 UID 和位号，当前板的完整器件 UID 观察未见它。仍需人工核对该器件是否应转 PCB。 |
| `component_extra_candidate` | 板上器件的 UID 与位号未在完整原理图捕获中找到。可能为仅在 PCB 放置的器件，不能据此直接删除。仅有已加载父图子集时会报告未知。 |
| `reference_change_candidate` | 两侧唯一 UID 相同、位号不同，PCB 原文的位号属性与器件 getter 同值。 |
| `footprint_reference_change_candidate` | 同一器件的两条封装引用均在同一工程库按完整身份读回，且封装 ID 不同。可复核关联变更，封装焊盘、几何与制造兼容性均未比较。跨库标识只列为 `footprint_namespace_differs`；仅有 getter 声称的库归属列为 `footprint_owner_unverified`。 |
| `pin_net_change_candidate` | 同一 UID 下，原理图引脚、实例焊盘和 PCB 原生 PADS 声明各自按精确编号唯一定位。板源 `PAD_NET` 的器件 ID 加局部 ID 必须等于该焊盘完整 ID，且所属器件、编号、网名一致。三份 PCB 证据一致且与原理图网名不同才给出候选。编号 `01` 与 `1` 分别处理。 |

重复 UID、交叉位号或同一位号对应不同 UID 时，相关器件归入歧义组。若原理图 UID 只能靠已加载器件的位号补得，或旧凭据没有记录该 UID 的来源，变更视图将其标成未知。未加载页面缺少可核实的封装关联时不会补猜。明确无编号的安装孔单独计数，不参与按脚号改网；归属不明、未识别的 PADS 端子或不完整引脚清单均会限制改网候选。

在端子行可以查看 `evidence.pad_assignment` 的状态、源编号和源网名。若 getter 与同一完整 ID 的源记录在器件归属、编号或网络上矛盾，显示 `pcb_pad_assignment_conflict`。缺少可绑定的源记录、原生过孔 ID 清单不可用或字段缺失，显示 `pcb_pad_assignment_unverified`；重复映射、同一 ID 命中焊盘与过孔等情况归入歧义。已知源网名也可用于 `net` 筛选。一个焊盘的矛盾只影响该编号；仅由封装内过孔产生的 `PAD_NET` 不会生成待改引脚。

每侧最多核实 128 种明确指向当前工程库的封装 ID。没有读取外部库或克隆几何的步骤。捕获凭据仅在本机短时有效，期限为 15 分钟，过期后需重新捕获。局部投影保留可核对的器件和引脚身份、网名以及可用的封装库和封装 ID。此流程不自动切换标签、执行 ECO 或保存，也不核实已铺铜、走线连通、当前原理图是否又被编辑或两侧数据是否已持久化。
