# 按原理图捕获改一个 PCB 位号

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
- `matches_original` 表示当前版本与备份相符。
- `other_or_additional_edits` 表示还存在其他差异，可能含编辑器产生的附带变化。
- `unverified` 表示备份与预期改号的绑定未能重建。

只读对照不会改变原回执，也无法独立证明当次请求的执行者、先后顺序或保存结果。核实后返回工作流的起点，核对下一项。每次变更均需新的预览和单独确认。

## 何时不能交接

- 缺少原理图网表明示 UID、只覆盖已加载的部分原理图、UID 或位号冲突、位号来源冲突、目标位号已占用时拒绝。仅按名称匹配或交换两个占用位号都不适用。保守接受 1～16 个 ASCII 字母接 1～12 个数字，拒绝仅大小写不同的改名。
- 无法把原生位号标签和组件逐一对应、锁定状态不明、原生 PADS 器件表或目标焊盘归属/编号/网络证据不完整时停止。位号变更不会帮用户处理网名差异、走线、封装变更、增删器件或原理图修改。
- 对其他差异，请在桌面编辑器中自行核对原理图和 PCB。单件改号不会触发全板导入。完成后重新核对同一逻辑板，并另行检查布线、DRC 和制造资料。
