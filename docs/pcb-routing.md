# 焊盘间的绕障走线草稿

## 一对焊盘

手动 `pcb.route` 将贯穿过孔放在同网实心焊盘中心时，会检查焊盘铜是否延伸到钻孔外。比如直径 8 mil 的圆焊盘与 12 mil 钻孔同心，会阻止预览。焊盘与钻孔只相切、形状或尺寸无法相互印证时也会停止；查看步骤的 `relations` 可定位对应焊盘。矩形按长边方向核对，圆角或尖角的额外铜面积不计。这项检查只说明名义几何搭接，制造所需环宽、塞孔和贴装工艺还需分别确认。

在目标 PCB 保持活动时，先用 `pcb.inspect` 的 `pad_links` 视图取得两端的器件 ID、完整焊盘 ID、网名和层。调用 `pcb.route_pads`，选择 `path:"avoid"`，即可查看同层正交走线草稿。下面各项距离均为 mil；示例中的宽度与间距应替换为该板实际要求。

```json
{
  "project": "<工程名>",
  "project_id": "<工程 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "start_pad": {"component_id": "<起点器件 ID>", "pad_id": "<起点完整焊盘 ID>"},
  "end_pad": {"component_id": "<终点器件 ID>", "pad_id": "<终点完整焊盘 ID>"},
  "net": "<共同网名>",
  "layer": 1,
  "width_mil": 8,
  "path": "avoid",
  "min_foreign_copper_gap_mil": 6,
  "min_outline_gap_mil": 10
}
```

绕障模式要求显式给出异网铜边最小间距。到板框中心线的最小内缩间距可省略，默认零；即便如此，整条线的铜宽也必须留在已核实的单个直边闭合板框内。两端须是同网、同一可用信号层、中心与器件归属可核实的实心焊盘。布线和板边几何须符合原生核对所支持的 0.001 mil 网格。已有 `direct`、`x` 和 `y` 模板保留原来的用法。

| 返回结果 | 下一步 |
|---|---|
| `state:"ready"` | 查看 `draft.points` 的完整路径及各段间距证据。`route.args` 可直接带入 `pcb.route`；`next` 只给出首个图元对应的 `pcb.preview` 参数，并绑定本次修订。 |
| `planning_unverified` | 查看 `planning.reason`；可能缺少可核对的焊盘中心、板框或障碍位置，或最后一次原生路线预检未就绪。 |
| `no_candidate` | 当前候选坐标与保守障碍包络内未找出满足检查的路径。仍可能存在其他走法。 |
| `search_limit` | 已到候选坐标、状态、板边比较或步数上限。可改用 `pcb.route` 明确给出已知走廊的拐点，再由相同的检查复核。 |

单对绕障和组试排在搜索前核对板框。若 `reason` 为 `single_outline_unverified`，单对读取 `planning.detail`，组试排读取 `items[].detail`。手动 `pcb.route` 指定板边间距后，每一步的 `steps[].route_constraints.outline` 返回 `reason` 和对应的 `detail`。双线与总线按每条线路的 `lanes[].issues[].outline_reason`、`outline_detail` 查看。先用同一窗口、同一 PCB 的 `pcb.inspect`、`view="outline"` 核查第 11 层，按下表区分原因。零间距仍需要真实板框。已核实板框但线路越界或净距不足时，查看该步的独立板边原因。

| `detail` | 含义与核对方法 |
|---|---|
| `outline_missing` | 文档源、原生图元与空间清单均未见第 11 层板框。图层定义本身没有板边几何。先确认活动板和板框是否存在。 |
| `outline_unsupported` | 第 11 层有不能按普通折线解析的记录或路径，如圆弧。请核对图元类型。 |
| `outline_structure_unverified` | 无法核实单个独立闭合直边轮廓。请检查多个轮廓、重复记录、断口、重复点、共线冗点、自交和坐标精度。 |
| `outline_source_mismatch` | 源记录、原生图元或空间清单之间的身份、数量或几何等信息不一致。请核对同一活动板的当前状态。 |
| `outline_read_failed` | 读取或解析未完成，例如原生接口异常。请先确认标签和宿主状态。 |

以上情况会阻止执行交接。双线和总线仍可显示给定轨迹之间的距离与长度，用于核对局部几何。器件分布、铺铜外接矩形和画布范围均不能证明实际板边。

选择候选坐标时优先考虑端点附近的障碍；全部适用层面上的已观察障碍仍参与检查。对无法还原精确铜形的对象，若包络可靠则可从包络外绕过；缺少可定位包络时不交接。搜索最多三轮、6200 个状态，每条候选最多 32 段。重铺前的未来铜形、制造规则和全板电气连通性均未验证。原生 DRC 可另行运行。

本操作只读。采用草稿后，每段的预览、执行和保存仍分别由用户决定；继续时在 `pcb.route` 中带入已确认的图元 ID。对结果未知的写入先查原回执与当前板，避免重复落线。

## 多个异网按顺序试排

`pcb.route_group` 只读。先用同一活动 PCB 的 `pcb.inspect` 读取焊盘关联，用真实 ID 替换下面的示例值。每一对的两个端点必须是同一网络、同一启用信号层上的已放置器件实心焊盘。各对可分别指定线宽和层，网名必须互不相同。每个器件焊盘在本次输入只能出现一次。两项最小间距须显式给出非负值，所有距离、线宽和坐标都用 mil。

```json
{
  "project": "<当前工程名>",
  "project_id": "<工程 UUID>",
  "pcb_id": "<活动 PCB UUID>",
  "min_foreign_copper_gap_mil": 6,
  "min_outline_gap_mil": 10,
  "pairs": [
    {
      "net": "SCL",
      "layer": 1,
      "width_mil": 8,
      "start_pad": {"component_id": "<U1 ID>", "pad_id": "<U1 上 SCL 的完整焊盘 ID>"},
      "end_pad": {"component_id": "<J1 ID>", "pad_id": "<J1 上 SCL 的完整焊盘 ID>"}
    },
    {
      "net": "SDA",
      "layer": 1,
      "width_mil": 6,
      "start_pad": {"component_id": "<U1 ID>", "pad_id": "<U1 上 SDA 的完整焊盘 ID>"},
      "end_pad": {"component_id": "<J1 ID>", "pad_id": "<J1 上 SDA 的完整焊盘 ID>"}
    }
  ]
}
```

一次提交 2～8 对，按数组顺序逐对搜索。先列最重要、可走空间最少的网络。程序只取一次板面障碍清单与板框，试排前后重新核对同一标签和源内容。若中途发现板面变化，整组停止。每条沿用单对绕障搜索预算。前序候选按实际线宽临时占用所在层，后续同层异网按两条线各自半宽加铜边间距绕开。异层走线的平行投影不互占，贯穿过孔则占用所有层。无法核实的一行不占用空间，后续行仍可继续搜索。默认只在指定层试排。需要规划换层时，在该行指定下节的 `multilayer`。更换顺序可能得到不同结果。

**先按行检查**　`state` 为 `candidates`、`partial`、`unavailable` 分别表示全部、有部分或没有候选。`index` 从 0 开始，`prior_indices`、`prior_segments` 和 `prior_vias` 给出本行纳入的前序候选索引、线段数和贯穿孔数。

- 只有 `state=candidate` 时才有 `draft.points` 和 `route.args`。第 i 项 `draft.steps[i]` 是 `points[i]` 到 `points[i+1]` 的接触、板边与异网间距检查。板边名义距离用 mil 近似展示。异网核对中的精确建模数与包络排除数包含适用的前序试排线段。
- 其他行的 `route`、`draft` 为空。先看 `reason`。网络名称缺失或重复、障碍清单不完整、信号层或单闭合板框未核实、端点归属或图源不符，都会停止该行。端点类错误再看 `endpoint` 和 `detail`。如进入搜索，查看 `planning` 的轮数、障碍、上限和停止原因。保守包络或预算阻断不能证明该网无解。

**逐条重新读板**　组内的临时铜只存在于这次计算。选择一条候选后，把该行完整的 `route.args` 交给只读 `pcb.route`。单对和多对返回的参数都包含 `expected_revision`。工具复核活动工程、窗口、整板源修订、端点、层、间距和每段状态。修订变化会返回 `stale_plan`，这时重新读取原单对或多对；修订相同且单条核对就绪后，可查看 `pcb.preview` 的第一步。写入和保存分别确认。每次写入后按剩余需求重新试排。独立手工输入 `pcb.route` 可以省略修订，也可以带经核实的写后 `after_revision` 和该路线已完成的图元 ID 继续复核。

各条候选是有限搜索的局部建议。没有全局最优保证，没有执行原生 DRC，无法确认电气连通性或未来重铺效果。整组不产生可执行写计划，也不提供一键完成布线的入口。

## 允许换层的正交草稿

同面焊盘之间遇到横跨通道的障碍，或者目标焊盘位于另一面时，可在 `pcb.route_pads` 中选择 `path:"avoid_layers"`。沿用上例工程、PCB、两端器件及焊盘 ID、共同网名，并把走线参数替换为下列字段。尺寸均为 mil，示例数值需按自己的板与加工要求选取。

```json
{
  "layer": 1,
  "width_mil": 6,
  "path": "avoid_layers",
  "min_foreign_copper_gap_mil": 6,
  "min_outline_gap_mil": 8,
  "multilayer": {
    "signal_layers": [1, 2],
    "end_layer": 1,
    "via_diameter_mil": 20,
    "via_hole_diameter_mil": 10,
    "max_vias": 2
  }
}
```

`layer` 须与起点焊盘所在信号层一致，`end_layer` 须与终点焊盘所在信号层一致。明确列出 2–4 个互异、已启用且未锁定的信号层，包括这两层。两端都在顶层、允许切到底层再返回时，可用上例。若终点在底层，将 `end_layer` 改为 2。两端始终需要可由器件、原生实例焊盘、源映射和中心位置唯一核对的实心焊盘。贯穿焊盘仍按跨层障碍处理，不作为两个可选择的独立表面终点。

搜索在同一轮内优先尝试较少过孔的路径。`max_vias` 允许 1–4，同层成功时可返回零孔。过孔按完整贯穿孔处理，即使只让线路使用顶、底两层，钻孔位置仍需避开未选内层上的铜和所有已观察到的通孔图元。铜边间隙以线宽或孔外径计算，板边核对以单个已验证直边闭合轮廓为准，可含凹角。板内切口、多个轮廓、曲线板边、盲埋孔、未建模的内电层以及制造钻孔间距不在已核实范围。无法确认贯穿层叠时，仅有无需换层且能独立核实的同层候选可以交接。

成功时查看 `draft.vertices`：相邻两个点同层代表一段直线，XY 相同而层不同代表一次贯穿过孔。`planning.vias_used` 给出孔数，`draft.steps` 给出逐步的接触、异网铜和板边证据，`route.args.steps` 为可交接的显式 `track`、`via` 清单。单对草稿在同一修订上重新调用 `pcb.route` 后才返回 `ready`。失败时不返回可执行的下一步；`through_span_unverified` 表示换层所需的原生层叠证据不足，`search_limit` 表示已触及有界搜索预算。两种结果都不能证明板上不存在其他走廊。

路线把换层步骤交给 `pcb.preview` 时，过孔动作同时保留 `change.route_transition.from_layer` 和 `to_layer`。两层必须是不同的信号层。预览及应用时会重读当前层叠，任一层缺失、停用、锁定或变为内电层时停止。该约束指明走线从哪层换到哪层，过孔仍是贯穿孔。单独添加贯穿孔可省略整个 `route_transition`。

多网时，`pcb.route_group` 的各个 `pairs[]` 可单独添加同形的 `multilayer` 对象，无需给行添加 `path`。每条成功草稿的线段只占用该信号层，贯穿孔占用所有层。后续允许打孔的行会纳入所有前序层的线段，按实际候选线段或贯穿孔所在的层逐步核距。查看 `prior_indices`、`prior_segments` 与 `prior_vias` 可区分前序来源、线段数和贯穿孔数。选择每一行之后仍需在当前板上重新运行该行的 `pcb.route` 并核对修订。草稿未写入、未保存，且尚未运行原生 DRC。
