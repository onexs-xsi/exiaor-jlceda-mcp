# 按原理图核对一项 PCB 变更

在 `board.compare_netlist` 的 `view: "changes"` 中，选择一行 `evidence.eco.eligible=true` 的候选。可处理一个位号或一个器件焊盘的网络分配。每次只选一项，使用同一逻辑板的 `board.eco_preview` 和 `board.eco_apply`，不调用原生整板导入。

## 改一个器件位号

已有器件的 PCB 位号与原理图不同，且两边都有相同的唯一 ID 时，可以把指定的原理图位号带到 PCB。例如原理图已从 C7 改到 C12，PCB 仍显示 C7。每次只改一件，只修改桌面编辑器中的活动 PCB，**不保存**。用户需要在编辑器内复查丝印间距和遮挡。

如需查验多项变化，请先建立[整板复核基线](board-eco-review.md)。

## 选择变更

1. 在目标原理图页执行 `board.capture_schematic`。核对工程、窗口、逻辑板、原理图和图页。保留本次的 `capture_id`。原理图与 PCB 分时读取，在 PCB 活动时无法用原理图接口实时核对先前的网表。期间如果又改过原理图，请重新捕获。
2. 手动激活同一窗口、同一逻辑板下的目标 PCB。向 `board.compare_netlist` 传入相同工程、逻辑板、本次捕获编号及活动 `pcb_id`，使用 `view: "changes"`。覆盖范围、终端证据和封装归属的判断见[变更清单](board-change-list.md)。
3. 查看 `status: "reference_change_candidate"` 的行。检查 `schematic_unique_id` 与 `pcb_unique_id`、`pcb_designator` 与 `schematic_designator`。只有 `evidence.eco.eligible: true` 的行提供 `evidence.eco.change`。它只表示当前两份观察支持进一步预检。检查冲突时会使用整份数据，分页或筛选不会掩盖被占用的位号。
4. 明确选择一行，将该行的 `change` 放入 `board.eco_preview`，其余身份按实际响应填写。请核实方向，`from` 是 PCB 当前值，`to` 是原理图捕获值。以下为示例参数。

```json
{
  "project": "示例板",
  "project_id": "<工程 UUID>",
  "board_id": "<逻辑板 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "capture_id": "<本次 capture_id>",
  "change": {
    "kind": "rename_designator",
    "unique_id": "<同一个 Unique ID>",
    "from": "C7",
    "to": "C12"
  },
  "save": false
}
```

同名窗口可填写 `editor.windows` 给出的完整 `window_id`。省略时仍绑定捕获所在窗口。切换文档由用户完成。预览会重新查当前 PCB 并核对标签、元件 ID、锁、原生源码和完整清单。查看 `before` 的组件和属性 ID、原位号及焊盘数，核对请求中的 UID、目标位号、捕获时间和工程身份。原理图网表来自先前的显式捕获，当前板内容另行获取，两者没有共同的实时快照。

## 只提交已确认的一件

确认本次预览后，将原样的 `request` 和 `plan_id` 一起交给 `board.eco_apply`。预览计划最多十分钟，同时受捕获剩余时间限制。写前在本机锁定工程，重新检查 PCB 和捕获，登记单次计划并备份当前 PCB 原文。窗口、活动标签、板归属、身份、原位号、板内容或锁状态变化都会阻止提交或使结果无法核实。

宿主仅接收一次该器件的位号设置。服务重新读取组件、位号属性、板上焊盘与 PADS 清单，独立核对原生源码中只有该 Designator 的值发生了预期变化。回执 `state: "verified"`、`designator_verified: true`、`other_records_unchanged: true` 表示本次内存读回满足上述条件。`saved: false`，磁盘或云端持久化尚未核实。另行保存前请确认这块板上的其他待保存修改。

出现超时、失联、不明确答复、其他记录变化或无法读回时，**不要重试**。用原计划号查 `operation.status`。用户手动核对窗口并激活原板后，可显式调用 `operation.recheck`。其中 `eco_evidence.relation` 可为：

- `matches_requested_designator_only` 表示当前文档版本与按已核实备份推算的单次改号相符。
- `matches_requested_pad_net_only` 表示当前文档版本与仅修改目标 `PAD_NET` 的 `padNet` 值相符。
- `matches_original` 表示当前版本与备份相符。
- `other_or_additional_edits` 表示还存在其他差异，可能含编辑器产生的附带变化。
- `unverified` 表示备份与预期变更的绑定未能重建。

只读对照不会改变原回执，也无法独立证明当次请求的执行者、先后顺序或保存结果。核实后返回工作流的起点，核对下一项。每次变更均需新的预览和单独确认。

## 同一个器件既改位号又改网

例如板上 C7 的 01 脚接 A，原理图 C12 的 01 脚接 B，两边器件唯一 ID 相同。在网络候选中看到 `designator_change_pending` 时，当前行的 `eligible` 为假，`change` 为空。

1. 在中控台选择「重查位号 C7」，或在同一板和采集下按 `designator: "C7"`、`change_status: "reference_change_candidate"` 重新读取变更清单。清除原网络筛选、页码和旧的 `expected_snapshot`。
2. 先核对新的位号候选，如需改号，单独预览、确认并检查位号读回。结果未知时先核查原回执。
3. 改号读回后，用新位号 C12 重新查询网络候选。原采集过期或原理图已变时先重新采集。仅使用新清单返回的改网资格和参数。

## 单焊盘改网

用 `change_status: "pin_net_change_candidate"` 找到目标。比如原理图将 U3 的 `01` 脚改为 `SDA`，PCB 仍为 `SCL`。核对该行 `evidence.eco`。保留原编号字符串，`01` 和 `1` 分开匹配。将同一清单的 `pcb_revision` 传给 `expected_pcb_revision`，并照原样带入 `evidence.eco.change`。

`board.compare_netlist.pcb_revision` 供 ECO 清单复核使用，`pcb.inspect.revision` 供 PCB 文档操作使用。两者计算方式不同，同一块板没有修改时也可能不同。重新查询时须在同一种接口内核对修订。

下面为 `board.eco_preview` 的参数示例。实际操作请替换全部示例值，不能将当前值和目标值对调。

```json
{
  "project": "<工程名>",
  "project_id": "<工程 UUID>",
  "window_id": "<原窗口标识>",
  "board_id": "<逻辑板 UUID>",
  "pcb_id": "<当前 PCB UUID>",
  "capture_id": "<采集编号>",
  "expected_pcb_revision": "<清单中的 pcb_revision>",
  "save": false,
  "change": {
    "kind": "reassign_pad_net",
    "unique_id": "<器件唯一标识>",
    "designator": "U3",
    "number": "01",
    "from": "SCL",
    "to": "SDA"
  }
}
```

- 器件须在双方位号、UID、封装编号相同且能唯一定位。启用工程库定义复查时，必须同时读到相同定义。不会改动封装。库标识不同仍须另行核对来源和几何。
- 脚号与两个网名各限 128 个 UTF-8 字节，不能含空白、双引号、反斜杠或控制符。两个具名网必须已在 PCB 存在。除目标焊盘外，原网和目标网各须有另一个经原生焊盘、源映射和 PADS 声明核实的端子。不会创建或删除网。
- 预检核对当前板源、组件、位号属性、焊盘锁定状态、精确编号和网名。目标焊盘必须能独立确认归属，且原生接口未报告直接接触。`contacts: 0` 仅代表 `getConnectedPrimitives(false)` 未报告其他直接连接的图元。
- 工具还会检查共用铜层的同中心焊盘，以及普通矩形、椭圆、长圆焊盘的内切铜盘与居中镀铜圆孔的环形铜面。此检查不完整覆盖矩形角部、偏心孔、自定义铜形或重铺后的覆铜。确认前请在 PCB 中查看邻近焊盘和覆铜，不要只看飞线。
- 核对 `before.pad_id`、`number`、`net` 和 `contacts`。确认后，将完整 `request` 和对应 `plan_id` 交给 `board.eco_apply`。工具先备份原板，只提交一次焊盘网络更新。原生读回、PADS 和板源须一致，除目标网络值外的板源记录须保持原样。
- 核对成功回执的 `operation="eco_pad_net"`、`pad_net_verified=true`、`pad_id`、`number` 与 `net`。只更改逻辑网络分配，飞线可能随之改变，不会布线、运行 DRC 或保存。请再次对照本板，检查 DRC，再决定是否保存。回执未定时按上文查询，不能重派发。

## 改号何时不能交接

- 缺少原理图网表明示 UID、只覆盖已加载的部分原理图、UID 或位号冲突、位号来源冲突、目标位号已占用时拒绝。仅按名称匹配或交换两个占用位号都不适用。保守接受 1～16 个 ASCII 字母接 1～12 个数字，拒绝仅大小写不同的改名。
- 无法把原生位号标签和组件逐一对应、锁定状态不明、原生 PADS 器件表或目标焊盘归属/编号/网络证据不完整时停止。位号变更不会帮用户处理网名差异、走线、封装变更、增删器件或原理图修改。
- 对其他差异，请在桌面编辑器中自行核对原理图和 PCB。单件改号不会触发全板导入。完成后重新核对同一逻辑板，并另行检查布线、DRC 和制造资料。
