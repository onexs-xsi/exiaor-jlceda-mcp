# 核对同一逻辑板的待审变更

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
  "limit": 20
}
```

清单的方向是“当前 PCB 记录 → 较早捕获的原理图记录”。每行分别列出 `pcb_value`、`schematic_value` 与 `evidence`。去掉 `change_category` 可以一起查看候选、歧义和未知，也可按精确位号 `designator` 或网名 `net` 查看；网名筛选主要用于端子行。非首页保留原查询并传入 `offset: next_offset`、`expected_snapshot: snapshot_id`。顶层 `unfiltered_category_counts` 与 `unfiltered_status_counts` 始终是全清单统计。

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
