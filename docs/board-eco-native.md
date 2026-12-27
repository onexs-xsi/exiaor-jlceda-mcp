# 从原理图向当前 PCB 发起原生整板导入

`board.import_preview` 核对用户选择的原理图来源和活动 PCB，生成短时计划。`board.import_apply` 备份当前 PCB 原文，向编辑器发出一次非强制的整板导入调用。**最终可能影响器件、位号、网络和已有铜。** 原生界面若显示确认或选择项，请逐项检查，由用户确认或取消。工具不会操作对话框，也不会发出保存命令。

## 建立同一逻辑板的证据

1. 在指定原理图页执行 `board.capture_schematic`，保留首个 `capture_id`。手动切到同一窗口、同一逻辑板下的目标 PCB。
2. 用本次捕获执行 `board.eco_review`，建立基线并检查完整变更清单。保留 `baseline_id`、`snapshot_id`、`baseline_at` 和对应的活动 PCB 标签。当前整板导入要求工程内只含一份原理图，允许同一原理图有多页。它必须是目标逻辑板唯一的父原理图，至少有一项有依据的候选，且摘要 `summary.gaps` 为空。发现身份、封装、端子、原生器件表或采集范围不确定时，可继续阅读清单。若同一工程还包含其他逻辑板的原理图，采集只覆盖可核实的子集。即使 `schematic_omitted` 为零，也会阻止原生整板导入。
3. 手动回到同一窗口、同一原理图的原始图页标签，再执行一次 `board.capture_schematic`。第二次采集时间须晚于基线建立的那一秒，即 `captured_at > baseline_at`。同一秒内相同内容可能复用原捕获 ID。保留新的 `capture_id`，再手动激活原 PCB 标签。
4. 填写以下只读预览。两个捕获必须仍有效，原页文档修订与捕获的原生网表、器件、端子投影都要一致。活动 PCB 的标签、板源及完整基线观察也须保持一致。

```json
{
  "project": "<工程名>",
  "project_id": "<工程 UUID>",
  "board_id": "<逻辑板 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "capture_id": "<首次原理图采集 ID>",
  "baseline_id": "<PCB 基线 ID>",
  "expected_snapshot": "<该基线的 snapshot_id>",
  "schematic_recheck_capture_id": "<基线建立后的重采集 ID>"
}
```

可带 `window_id` 精确限定窗口。预览返回 `request`、`plan_id`、`expires_unix`、`schematic_id`、`tab_id`、两次原理图采集时间、原页修订和 PCB 来源证据。计划最多有效十分钟，并受首份采集的十五分钟期限约束。

**PCB 活动时无法同步验证原理图。** 两次采集只说明观察到的原页与网表相同；没有逐页比较所有原理图的完整源。预览清单供参考，工具无法获得原生对话框中最终选中的变更集。两次采集之后若又改过原理图，请重新开始。

## 提交、返回与复查

确认整个板的影响范围后，用原样 `request`、`plan_id` 手动调用 `board.import_apply`。服务取得工程租约，重查基线、捕获、时限和活动板，登记单次计划并备份，再对明确的父图 UUID 调用一次 `eda.pcb_Document.importChanges(schematic_id)`。原生流程可能等待用户，也可能自行返回。已有 PCB 待保存内容应一并考虑，备份仅覆盖这次活动 PCB。

| 回执 | 可以确认的事实 |
| --- | --- |
| `state="rejected"`、`dispatched=false` | 最终守卫拒绝，或传输明确未启动原生操作。 |
| `state="unknown"`、`dispatched=true` | 已调用原生接口。`native_returned` 可能是布尔值，也可能没有取得；即使为 `true` 也不能确认导入已完成。 |
| `state="unknown"`、`dispatched=null` | 传输中断或回包无法绑定，派发情况未知。 |
| `post_source_relation` | `unchanged` / `changed` / `unavailable` 描述同一标签上即时两次读回与派发前原生板源修订的关系。板源变化的造成者、延迟操作和对话框的选择均未核实。 |

在原窗口检查原生流程。不要因超时、返回 `false` 或板源暂时未变而重新发起。先用原计划号查 `operation.status`，再在原活动 PCB 上用**首个** `capture_id` 和原 `baseline_id` 重新调用 `board.eco_review`；开始新一轮复查时省略上一次的 `expected_snapshot`。变更行消失或出现是分时观察结果。确认内容、铜和原生 DRC 后，由用户另行决定是否保存。基线或捕获过期后只能建立新的观察，原操作回执仍可单独查询。
