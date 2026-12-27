# 桌面 PCB 操作示例

从已打开的工程开始。先在嘉立创 EDA 专业版选择要查看的 PCB，通过 `project.documents` 核对工程 UUID、当前活动 PCB UUID 和所属逻辑板 UUID。窗口重名时，用 `editor.windows` 取得该窗口的 `window_id`，在后续请求中带上它。

以下示例使用 PowerShell 7 和已加入 PATH 的 `exiaor-jlceda-mcp`。点坐标写作 `{x,y}`，PCB API 的绝对坐标、线宽、孔径和净距使用 mil，1 mil 等于 0.0254 mm。器件旋转和圆弧扫角使用度。请用当前板的实际坐标、网络和对象 ID 替换示例值。

```powershell
function Read-Capability([string]$id, [hashtable]$argsMap) {
    $reply = $argsMap | ConvertTo-Json -Depth 64 -Compress |
        exiaor-jlceda-mcp read $id --stdin
    if ($LASTEXITCODE -ne 0) { throw "读取 $id 失败，请查看错误输出。" }
    $reply | ConvertFrom-Json -AsHashtable -Depth 64
}
$project = @{project='示例控制板'; project_id='<工程 UUID>'}
$tree = Read-Capability 'project.documents' $project
$pcb = $project + @{pcb_id='<当前活动 PCB UUID>'}
```

要从查询结果进入编辑，在 `pcb.inspect` 的参数里加 `include_revision=$true`。把返回的 `revision` 带入 `pcb.preview` 的顶层 `expected_revision`，保持工程、窗口和 PCB ID 一致。若图纸已改动，重新读取并核对新位置。`snapshot_id` 只用于指定视图的续页核对，不能填入 `expected_revision`。

## 查位号、焊盘与网络

```powershell
$part = Read-Capability 'pcb.inspect' ($pcb + @{view='components'; designator='U1'})
$links = Read-Capability 'pcb.inspect' ($pcb + @{
    view='pad_links'; component_id='<U1 的器件原语 ID>'; limit=20
})
$logical = Read-Capability 'pcb.inspect' ($pcb + @{view='netlist'; designator='U1'})
$copper = Read-Capability 'pcb.inspect' ($pcb + @{view='net_objects'; net='GND'})
```

- `pad_links` 按当前板的 `PAD_NET` 记录核对完整实例标识。器件标识与源局部标识按原顺序无分隔拼接，其结果须唯一且等于原生实例标识。`owner_id_number_net_agree` 要求实例焊盘的父器件、编号和网名各自吻合，编号在该器件内唯一。`id` 是原生实例标识，`source_local_id` 保留源记录的局部标识。手动布线的 `pad_id` 使用前者。空网名表示两边都观察到未分配，未编号孔单列。
- 若同一类源记录对应器件过孔，`kind: component_via` 单列原生过孔网名、空间摘要的父器件和源局部标识。`component_via_id_net_agree` 要求编号等于局部标识、摘要属于该器件且层为 12、网名一致。过孔的 `native_number` 为 `null`。`coverage.matched_component_pads` 与 `matched_component_vias` 分别统计核对一致的两类，`exact_id_pairs` 也包括编号或网名待核对的已配对实例。未匹配的映射保留独立行。各项均不代表走线已经导通。
- 遇到重号、空号或无归属的板级孔，先看每行的 `kind`、`status`、`native_number`、`source_number` 和各自网名。字符串 `01` 与 `1` 分别保留。圆形非镀孔描述形状和镀层，其安装用途需用户确认。
- `netlist` 显示原生 PADS 信号声明。`net_objects` 显示指定网络的图元和另行读取的板源证据，原生汇总线长沿用编辑器报告的单位。需要检查同层接触时查 `pcb.audit` 的 `contacts` 视图，查看未建模对象和范围后再解释结果。

`pad_links`、`netlist`、`net_objects`、`rules` 和 `component_bounds` 续页时，沿用原条件，将 `offset` 设成返回的 `next_offset`，将 `expected_snapshot` 设成此次的 `snapshot_id`。收到快照变化错误后，从第一页重新读取。

## 按给定清单摆件

先从 `components` 读取每个实例的当前坐标、旋转和所在面。`component_bounds` 以 mil 返回实例的原生轴对齐外接矩形。把实际原值填入 `from`，目标位置填入 `to`。

```powershell
$moves = $pcb + @{
    moves=@(@{
        id='<器件原语 ID>'; designator='U1'
        from=@{at=@{x=1000;y=500};rotation=0;layer=1}
        to=@{at=@{x=1100;y=550};rotation=0}
    })
    min_component_gap_mil=10
    min_outline_gap_mil=20
}
$placement = Read-Capability 'pcb.placement' $moves
```

`moves` 按给定顺序评估，对每一步及最终位置给出 `steps[].clearance`。省略两个间距字段时可查看风险提示。填写数值后，指定范围内的碰撞或证据不足会阻止建议该步操作。器件外接矩形在二维平面比较，涵盖正反两面的候选。板边净距依赖单一、可核对的矩形板框中心线。旋转后的精确边界、三维高度和庭院间距需另行核实。

填写净距要求时，工具在生成下一步预览参数或确认目标位置前，会核对每步和最终位置的间距结果。器件间距要求完整的实例清单，板边间距要求矩形四边的余量与最小值相符。若回包数据矛盾或缺失，不会生成下一步参数。请复核当前板和清单，避免沿用旧预览。

## 从两颗器件焊盘生成路径草稿

用 `pcb.inspect` 的 `pad_links` 找到两颗具名同网、同层且可核实实心中心的器件焊盘。把各自行的 `id` 和 `component_id` 带入请求，坐标由工具读取。以下示例在顶层按先横后竖的方向准备一条线宽 8 mil 的路径，要求铜边离板框中心线至少 10 mil。

```powershell
$template = $pcb + @{
    start_pad=@{component_id='<起点父器件 ID>'; pad_id='<起点完整实例 ID>'}
    end_pad=@{component_id='<终点父器件 ID>'; pad_id='<终点完整实例 ID>'}
    net='SIG'; layer=1; width_mil=8; path='x'; min_outline_gap_mil=10; min_foreign_copper_gap_mil=6
}
$draft = Read-Capability 'pcb.route_pads' $template
$draft.state
$draft.endpoints
$draft.draft.points
```

`path='direct'` 连接两个中心，允许斜线。`x` 先横后竖，`y` 先竖后横。两点水平或垂直对齐时只生成一段。返回的 `draft.steps` 逐段列出当前板上观察到的接触及板边条件。端点未核实时返回 `endpoints_unverified`，此时没有草稿或可交接参数。`blocked` 表示端点已核实但路径含冲突或其他未核实条件，`needs_binding` 表示已有重合图元需要核对。两种状态都不会给出写入预览步骤。

需要尝试绕开障碍时，选择 [同层正交避障](pcb-routing.md) 的 `path='avoid'`，显式提供异网铜净距。成功时再看逐段结果，失败时查看 `planning.reason`。

有 `route` 时，可在中控台带入手动路径表单，或把 `$draft.route.args` 原样传给 `Read-Capability 'pcb.route'` 再次读取。只有 `ready` 提供单个后续预览。使用者可在路径表单修改拐点，或者明确给出换层过孔。异网铜的规则净距仍需另行核对。

## 按明确拐点分段布线

```powershell
$route = $pcb + @{
    net='GND'; layer=1; start=@{x=1100;y=550}; line_width=8
    steps=@(
        @{kind='track';to=@{x=1180;y=550}}
        @{kind='via';to_layer=2;hole_diameter=12;diameter=24}
        @{kind='track';to=@{x=1180;y=620}}
    )
}
$path = Read-Capability 'pcb.route' $route
```

每个 `track` 从上一点画直线。`via` 在当前点放置普通通孔过孔，其后使用明确指定的铜层。顶层为 1、底层为 2，内铜层 ID 为 15 至 44，仍需当前 PCB 启用该层。工作流要求已存在的具名网络。

如果起终点应落在特定焊盘上，先用 `pcb.inspect` 的 `pads`、`pad_links` 核对实际焊盘 ID、父器件 ID、中心位置、所在层和网名，把路径坐标填成这两个中心。以下条件可分别使用。

```powershell
$route['start_pad'] = @{pad_id='<起点焊盘 ID>';component_id='<起点器件原语 ID>'}
$route['end_pad'] = @{pad_id='<独立板级终点焊盘 ID>'}
$route['min_outline_gap_mil'] = 8
$route['min_foreign_copper_gap_mil'] = 6
$path = Read-Capability 'pcb.route' $route
```

`component_id` 省略表示明确选择独立板级焊盘。器件焊盘应同时给出所属器件 ID。每步用同一网络、端点坐标、起始或最终信号层核对两端，结合原生焊盘、空间查询和板源归属记录取证。目前可绑定证据一致、中心有铜的单信号层常规矩形、椭圆或长圆焊盘。器件焊盘还要求其原语 ID、父实例、编号和网络能与板源映射核对；仅凭编号得到的候选会标为未核实。钻孔、特殊分层形状、位置冲突或归属不清会阻止带该条件的操作。

`min_outline_gap_mil` 从每段走线外缘或过孔外圆量到板框中心线，包含半线宽或半外径。零允许恰好贴边。模型接受板框层 11 上单个、原生几何与板源一致的闭合直边多段线，含矩形和简单凹多边形。模型要求 3–128 个顶点，坐标、宽度和指定间距能表示在 0.001 mil 网格内。开口、自交、连续共线顶点、额外轮廓、曲线或未知轮廓给出未核实。整段进入凹口时，即便两个端点都在板内也会阻止操作。板框线条本身的显示宽度不作为加工余量。

例中的 `min_foreign_copper_gap_mil=6` 要求拟画走线或普通过孔的铜外缘与相关层已有异网铜至少相隔 6 mil。两根 4 mil 宽的平行线需要至少 10 mil 中心距。新走线检查所在铜层和跨层对象，通孔检查穿过的铜层。同网对象仍接受原有接触与分段检查。恰好达到正门限可以继续，指定零也保留原有异网接触保护。

查看每步的 `route_constraints.foreign_copper`。对原生几何与来源相符、可在 0.001 mil 网格表示的直线或普通圆过孔，按精确平方距离比较，`nominal_gap_mil` 只供阅读。焊盘、弧、已生成的覆铜和其他形状可用保守包围范围排除明显够远的对象。近处只有包围范围、网名或层不清、孔内可能无铜，以及未能定位的器件或焊盘映射，都会留下未核实项。报告区分 `below_minimum` 与 `unverified_candidates`，最多列出八项示例。两种情况都会阻止下一步；从焊盘生成的模板仍可查看草稿。结果仅描述当时观测的铜，不包含未来重铺、制造公差或规则认证。

首尾绑定与板边结果见 `route_constraints.start_pad`、`end_pad` 和 `outline`。工作流把指定的各项条件保留在每个单步建议里。`pcb.preview` 再次检查并在顶层返回 `route_constraints`，计划号绑定该份证据，实际派发前还会重读。没有指定这些条件时，结果沿用一般线路接触检查。

即使未指定首尾焊盘，工具仍会核对原生中心与独立空间包围框。全板清单有时只给出普通焊盘对象，缺少父器件读取方法。此时要求器件引脚、全板焊盘、空间归属和板源映射唯一对应，且两份原生数据的编号、坐标、几何和锁定状态一致。

对于这类顶层或底层的正交实心焊盘，空间包围框可能比原生读数精细。工具允许包围框中心与宽高全部按 0.1 mil 取值后恰好匹配原生读数，并拒绝半格边界。端点仍须与原生坐标完全相同。避障取两种范围的并集，不缩减净距，不用近似范围证明过孔铜环搭接。

板源列有器件端子、但原生清单缺少对应实例时，`steps[].relations` 会标出受影响端子的完整 ID、父器件和源局部 ID。能核对端子的原生层与外接框时，只阻止可能接近该框的路线；只有层证据时会阻止可能经过该层的步骤，层和位置都未知时无法排除整条路径。可用 `pcb.inspect` 的 `pad_links` 核对该实例后再预览。

先查看 `steps[].relations`、`planned_contacts`、阻止原因及省略数量。线路检查比较已有线、过孔、焊盘及可识别铜对象。靠近未知形状或不能确认的层时可能阻止该步。没有制造间距合规结论。工具不选择路径、优化拐点或派发写入。

器件内普通过孔也参与接触核对。端点接到同网顶层或底层时，需要源映射、原生父器件摘要、层、网名和圆环外接框均吻合，并能触及孔外的铜。异网接触会阻止该步，内层孔环缺少逐层证据时返回未核实。器件内过孔不能作为本路径“已新增过孔”的回执绑定，也不能作为独立过孔移动或删除。

当 `state="ready"` 时，`next` 只给出一个绑定当前修订的 `pcb.preview`。按下节确认并执行后，从已核验的回执取 `primitive_id`，将它按原顺序追加到 `completed_ids`，用同一份路径重新读取。遇到 `needs_binding` 时先查现场对象和既有回执。摆件则用原摆件清单重新读取。`complete` 表示当前画布上的目标或已绑定图元满足该工作流的观测条件。

## 图形与单项修改

回执为 `unknown` 时，停止下一步，保留完整计划编号，在同一窗口对照[板源目标、填充及网络记录](operation-evidence.md#核对-pcb-图元覆铜和网络记录)。请勿自动重发原计划。

用 `pcb.inspect` 的 `drawing` 视图查看顶/底丝印层 3、4 或板框层 11 上的线、弧和多段线。V4.1.140 按层获取多段线时可能把其他层的路径配给当前图元。工具先读取原生清单，再按层和 ID 筛选。下例预览一段顶层丝印弧。

```powershell
$graphic = Read-Capability 'pcb.preview' ($pcb + @{
    change=@{kind='add_graphic_arc';layer=3;start=@{x=100;y=100};
             end=@{x=140;y=140};sweep_degrees=90;line_width=4}
    save=$false
})
```

| 任务 | `pcb.preview` 的 `change.kind` 与核对要点 |
| --- | --- |
| 绘制独立线、弧 | `add_graphic_line`、`add_graphic_arc` 用原生单段 `Polyline` 记录。弧用起终点和有符号扫角，正值逆时针，非零且绝对值小于 360 度。若编辑器转换时自动闭合或改变路径，预览会停止。单段不能证明板框闭合。 |
| 移除独立线、弧 | 使用 `remove` 与精确 ID。上述新增图元的 `source_delta.graphic_primitive` 为 `graphic_polyline`，删除时用该值作为 `primitive`。它只接受一段无网络的直线或圆弧。原生 `Line`、`Arc` 分别取 `graphic_line`、`graphic_arc`。 |
| 调矩形板框 | `resize_outline_rect` 需要已有四条轴对齐直边组成的单个板框多段线 ID 和 `rect.min/max`。整张板的外框、开槽与闭合关系另行核对。 |
| 新增给定轮廓 | `add_outline_polygon` 在板框层 11 创建一条闭合直边多段线，接受凸形或凹形。`points` 按周边顺序给出 3 至 128 个顶点，坐标用 0.001 mil 网格，绝对值不超过 1,000,000,000 mil；`line_width` 为正数。不要重复首点或顶点、插入共线中间点、自交或折返。读回核对整个周边。其他轮廓与本轮廓的交互、外框或切口用途需另行复核。移除时用 `remove`、回执中的原语 ID 和 `primitive: outline_polyline`。 |
| 移动或调整独立非金属化孔 | `modify_npth_pad` 指定现有原语 `id`，可传新中心 `at`、新圆孔直径 `hole_diameter` 或两者，单位为 mil。限已解锁、无网、位于多层 12、圆盘及圆孔同心的独立焊盘。新孔径不能超过预览 `before.default_pad_mil.width`。保留原编号、默认盘径和其余属性；器件焊盘、椭圆槽孔与偏心孔不适用。此操作不核对新位置与其他钻孔或铜的加工间距。 |
| 改文字或移动位号 | `modify_text` 修改独立丝印文字。移动位号前查 `designators`，`move_designator` 需要属性 ID、器件 ID 和原位号。 |
| 改走线或过孔 | `modify_track` 核对原网名与层，指定新起终点和线宽。`modify_via` 核对原网名，指定中心、孔径及外径。 |
| 覆铜边界和重铺 | `add_pour_polygon` 接受 3 至 128 个有序顶点，首点无需重复，坐标网格为 0.001 mil。添加边界后，如需重铺，单独预览 `rebuild_pour` 并指定覆铜 ID、层和网名。重铺的回读范围见回执中的源差异。 |

直接用 `add_track` 或 `modify_track` 时，若与同层直线共用端点，所读网名必须与请求一致。具名网络区分大小写。明确无网的两段可以共用端点，缺少网名证据时停止。交叉、分支与重叠仍会被拦截。

`add_via` 和 `modify_via` 会从板源和原生过孔清单检查目标中心，包括原生清单中的器件内过孔。同中心已有其他过孔时停止。这项检查仅比较中心，不测钻孔边缘净距，也不覆盖焊盘孔。新增闭合板框或调整矩形板框时，会检查板框层已有多段线能否确认与目标周边完全重合。外框和切口相互穿越仍需另行复核。

要在空板上创建第一个具名网络，可在单独的 `pcb.preview` 中使用以下 `change`。中心坐标、孔径和外径均为 mil。

```json
{"kind":"add_via","net":"SENSOR_A","create_named_net":true,"at":{"x":200,"y":200},"hole_diameter":12,"diameter":24}
```

预览的 `will_create_named_net` 应等于所填网名。确认预览后，一次原生新增过孔调用会同时创建该网络；成功回执用 `primitive_id` 标识过孔，用 `source_delta.created_named_net` 标识新增网络。可再用 `pcb.inspect` 的 `vias` 和 `nets` 视图分别复查。若该名称已存在，去掉 `create_named_net` 可在已有网上放置过孔；省略此选项时，空网名仍表示未分配。

删除独立过孔使用 `{"kind":"remove","primitive":"through_via","id":"<过孔 ID>"}`。若该过孔是一个具名网在原生清单中的唯一对象，板源中也只有它引用此网，并能确认唯一的默认网络及规则选择器，预览会显示 `may_remove_unused_named_net` 和精确网名。确认后，宿主可随过孔一并清除该网。回执仅在源记录、原生网名及成员三方均确认清理后给出 `source_delta.removed_unused_named_net`。若网保留，回执按普通过孔删除记录。预览未标出网名而实际发生网络删除时，结果为未核实；请按原计划号与当前板核对。

## 确认、保存与异常核对

在 V4.1.140 中，原生生成区可以与边框共用一个标识。此时 `before.derived.id` 和 `source_delta.rebuilt_fill.id` 表示 `POURED` 的复合源记录键。核对时同时检查边框归属、图层、子填充标识、路径和线宽。调用 `rebuild_pour` 或删除边框仍然使用原边框 ID。填充路径非空不保证电气连通，也不表示通过设计规则检查。

删除覆铜边框时，用 `remove` 指定 `primitive: copper_pour` 和边框 ID。预览的 `before.derived` 为 `null` 表示未观察到该边框的生成区，有生成区时显示其 ID、子填充数量及形状摘要。执行只调用一次边框删除，随后核对边框及其生成区已从板源和原生清单消失，并复查其他生成区的 ID、归属和层。当前支持每个边框至多一个可核实生成区、其中至多一个子填充。读回仍有残留或出现旁路变化时，请查回执与活动 PCB，不要重放删除。

工作流的 `next.args` 应整份送入 `pcb.preview`，其中包含当时修订和本步保护字段。独立图元操作可直接预览。核对预览的 `pcb`、`before`、`request.change`、`save_scope`、`expires_unix`。确认后，把预览原样返回的 `request` 与 `plan_id` 交给写入入口。以下以已预览的丝印弧为例。

```powershell
@{request=$graphic.request;plan_id=$graphic.plan_id} |
    ConvertTo-Json -Depth 64 -Compress |
    exiaor-jlceda-mcp write pcb.apply --stdin
```

成功回执区分 `applied`、`verified` 和 `saved`。默认 `save=false`，已核验的画布修改可以仍未保存。在预览时选择 `save=true` 会保存整个活动 PCB，包括预览前已有的待保存改动。也可在完成数步后单独使用 `editor.save_scope`，提供工程名、工程 UUID 及 `document_id`，查看范围和 `can_save`。选择 `after_save:"stay"` 保持当前标签，确认后将该预览的 `request` 与 `plan_id` 交给 `editor.save`。

如果调用超时、保存失败或结果不明确，用原 `plan_id` 读取 `operation.status`，再在 `pcb.inspect` 按确切图元 ID 查现场。需要比较备份和当前文档时，可用 `operation.recheck` 提供同一工程、`document_id` 与 `plan_id`。先弄清已发生的操作，避免重复创建。

## 导出 PCB 物料表与测试点报告

PCB 的物料工作簿用 `pcb.export` 的 `bom_xlsx`。原理图的物料工作簿用 `schematic.export` 的 `xlsx`。在中控台按工程和活动文档选定来源。使用 MCP 时可以先查 `eda_schema` 的 `{"id":"pcb.export","kind":"test_point_csv"}`，查看单项参数。

```powershell
# $pcb 使用上文已核实的活动板标识，重名时还需包含 window_id。
$output = Join-Path (Get-Location) 'test-points.csv'
($pcb + @{format='test_point_csv'; output=$output}) |
    ConvertTo-Json -Compress | exiaor-jlceda-mcp write pcb.export --stdin
if ($LASTEXITCODE -ne 0) { throw '导出失败，请先检查目标路径和编辑器状态。' }
```

- `test_point_csv` 读取原生测试点报告，按列名核对 `Number`、`Net`、`Center X`、`Center Y`、`Layer` 和 `Hole Size`。记录中的两轴须是有限数值。若 `format_check.header_only=true`，保留原始表头，报告数据行数为零。仍需查看 PCB 上的测试点设置。
- `test_point_xlsx` 和 `bom_xlsx` 应指定新的 `.xlsx` 路径。程序从各自的原生接口取得工作簿，核实包成员校验和与工作表链接。文件的来源见 `format_check.report_kind`，未读取具体单元格。
- 测试点接口没有选择坐标单位的参数。程序未核实测试点覆盖、坐标单位、原点以及与制造资料的对齐情况。原生接口无文件或返回格式不符时停止，不更换来源或重新生成。

## 导出当前 PCB 的贴片坐标工作簿

激活目标 PCB，为 `pcb.export` 指定格式 `pick_place_xlsx` 和一个尚不存在的本地 `.xlsx` 文件。需要原生 CSV 时，分别调用 `pick_place_csv` 并指定 `.csv` 文件。两种格式都向桌面请求毫米单位。

贴片 CSV、贴片 XLSX 和 Gerber ZIP 在生成文件前后各读取一次活动板的画布原点偏移。两次均可读且相等时，`source_stability.canvas_origin` 给出画布相对于数据原点的 `offset_x_mil` 和 `offset_y_mil`，单位为 mil。两次均无法取得有限的 X/Y 时，该字段为 `null`，仍按活动标签和板源核验。偏移发生变化或只有一次可读会返回 `pcb_origin_changed`，不发布文件。回执中的 `manufacturing_origin_verified:false` 表示偏移只来自画布；制造原点以及它与贴片坐标或 Gerber 文件的对应关系仍需复核。

```powershell
$output = Join-Path (Get-Location).ProviderPath 'placement-001.xlsx'
($pcb + @{format='pick_place_xlsx'; output=$output}) |
    ConvertTo-Json -Compress | exiaor-jlceda-mcp write pcb.export --stdin
```

XLSX 保留桌面贴片坐标接口返回的原始字节。工具核对导出前后的活动板和板源、工作簿成员校验和、工作表链接，并从磁盘回读新文件。回执中的 `format_check.coordinate_units_evidence="api_request_only"` 表示毫米来自接口请求。逐格坐标、制造原点及器件是否齐全仍需在交付前复核。

原生 CSV 的 `format_check.placement_summary` 按文件数据行汇总。位号按整格去首尾空白、区分大小写统计；`duplicate_rows` 是同一位号首次出现后的重复行数。若不同位号超过 65,536 个或其 UTF-8 内容合计超过 2 MiB，`designators.complete` 为 `false`，去重数与重复数均为 `null`，其余统计继续。回执只返回计数。板面、SMD 标志和旋转角度分别统计；未识别值计入 `unknown`。角度按文件中的度数归类，−90 和 360 等值归入 `other`。

`coordinate_pairs.mid/reference/pad` 分别对应中心、参考点和焊盘坐标。每组独立报告 X/Y 列及有限数值对、两轴均有毫米证据、含其他已知单位或单位冲突、单位尚不明确的行数。可选列缺少、只出现一轴、重名时，`columns` 分别为 `missing`、`partial`、`ambiguous`；这时 `unreadable_pairs` 表示按这些列无法核对的行数。即使中心坐标的单位已确认，也须单独查看参考点和焊盘坐标。制造原点及文件与板上器件清单的覆盖关系仍需自行核对。

## 导出当前 PCB 的装配 STEP

在 EDA 中激活目标 PCB。为 `pcb.export` 选择 `assembly_step`，指定已有本地目录中的新 `.step` 文件。桌面按装配体（`Outfit`）导出，请求元素为器件模型（`Component Model`），并关闭按器件高度自动生成占位模型。宿主可能加载已关联的库模型。只有原先以 STEP 导入的器件模型能体现在该导出中。

```powershell
$destination = Join-Path (Get-Location).ProviderPath 'assembly-001.step'
($pcb + @{format='assembly_step'; output=$destination}) |
    ConvertTo-Json -Compress | exiaor-jlceda-mcp write pcb.export --stdin
```

工具在一次原生调用中取得同一份 STEP 文件，核对导出前后的活动标签和板源，再独占发布到新路径，逐块回读比对全部字节并返回 SHA-256。`saved=false` 表示没有调用 PCB 保存。STEP 原文上限为 32 MiB，其他 PCB 导出格式上限为 10 MiB。

原文不超过 5 MiB 时，回执 `transfer.method` 为 `inline_base64`。更大的文件由桌面在内存中无损压缩，方法为 `zlib_base64`。两种方式都只生成一次导出物，`transfer.payload_bytes` 记录编码前的传输字节数，`bytes` 和 `sha256` 对应落盘的原始文件。压缩传输时，Rust 还会检查单一数据流、长度、zlib 校验和与原始 CRC32，`blob_crc32_verified=true` 表示原文 CRC32 一致。桌面无需写中间文件。

压缩体最多 6,225,920 字节，连同 Base64 编码、格式证据及其他字段仍须符合桌面 CLI 的 8 MiB 返回上限。已压缩的 ZIP 或图像可能仍然太大。`transfer_too_large` 表示压缩体过大，`transfer_unavailable` 表示未能压缩，`transfer_mismatch` 表示传输校验失败。三者均不会发布新文件。若整条 CLI 回包失败，先核查目标路径和返回状态。需要更大文件时可在桌面使用原生导出。

支持单一 DATA 段、自包含的 STEP Part 21 文件。工具核对标准头、非空实体记录、文件内实体引用和结束标记。截断、重复实体号或悬空引用会阻止发布。原文过大返回 `too_large`；实体定义数或引用的不同实体号各自超过 500,000 时返回 `step_entity_limit`。成功回执中的 `format_check.entity_records` 是文件实体记录数。器件覆盖、三维变换、高度和干涉仍需在机械 CAD 中对照实际装配要求复核。

## 导出当前 PCB 的原生 PADS 网表

在 EDA 中激活目标 PCB，选一个已存在的本地目录，为本次捕获指定尚不存在的 `.asc` 文件。此操作创建本机文件，使用 CLI 的 `write` 入口。

```powershell
$destination = Join-Path (Get-Location).ProviderPath 'board-nets-001.asc'
$receipt = ($pcb + @{format='pads_netlist_asc'; output=$destination}) |
    ConvertTo-Json -Compress | exiaor-jlceda-mcp write pcb.export --stdin
if ($LASTEXITCODE -ne 0) { throw 'PADS 导出未确认，请查看错误输出。' }
$receipt | ConvertFrom-Json | Select-Object output, bytes, sha256, captured_at_unix_ms, readback_verified, saved
```

文件保留第一次原生返回的完整字符串，包括原有换行、空行、备注和可能存在的 BOM。实际文件编码为 UTF-8。部分 PowerPCB 标头声明 CP936，该声明按原文保留。含中文的文件在按标头自动选 CP936 的软件中可能显示乱码。可用 `format_check.file_encoding` 和 `header_declared_encoding` 区分两者。宿主返回字符串，原始字节编码未知。

`captured_at_unix_ms` 是首次读取原生字符串后记录的 UTC Unix 毫秒数。工具在同一个活动 PCB 标签上读取两次网表，按共用解析器核对完整信号段与结束标记。归一化比较允许原生导出时钟变化。板源在读取前后须一致。回执分别列出信号、空信号、声明端子及无法无歧义拆分的端子数量，并记录新文件回读后的 SHA-256。`saved=false` 表示导出没有保存 PCB。PADS 正文没有板 UUID，这些逻辑声明不能证明已布铜连通或上次保存状态。

## 对照同一逻辑板的原理图和 PCB 网表

在同一桌面窗口中，手动激活选定逻辑板下的原理图页，取得一次短时凭据。随后手动激活该逻辑板下的 PCB。

```powershell
$board = $project + @{board_id='<逻辑板 UUID>'}
$capture = Read-Capability 'board.capture_schematic' ($board + @{
    schematic_id='<父原理图 UUID>';page_id='<当前活动图页 UUID>'
})
# 手动选中同一窗口的 PCB 标签后再执行下面的调用。
$comparison = Read-Capability 'board.compare_netlist' ($board + @{
    pcb_id='<当前 PCB UUID>';capture_id=$capture.capture_id;view='findings';limit=20
})
```

捕获取得工程、窗口与逻辑板身份、图页及网表摘要，以及经过筛选的位号、唯一 ID、引脚编号和网络观测。投影记录暂存于本机状态目录的 `board-observations` 子目录。每条记录最多 2 MiB，最多同时保留 32 条有效记录。900 秒后凭据失效，后续访问该目录时清理过期记录。目录另存最近访问时间，用于识别系统时间倒退。

多父原理图工程只纳入能以唯一的位号和唯一 ID 对照当前父图已加载器件的部分。省略范围在 `schematic_coverage`。

对照时先核实器件身份，再对同一编号分别列出原理图引脚、PCB PADS 逻辑端子以及实例焊盘上的网名。遇到重复身份、重复编号或不明归属时保留歧义。未编号非镀圆孔单列。用 `view:"components"` 查器件，`view:"terminals"` 查端子；`designator`、`net` 支持精确筛选。续页沿用捕获凭据和筛选，传回 `snapshot_id` 作为 `expected_snapshot`。`unfiltered_status_counts` 为整次比较的统计。

原理图捕获与 PCB 读取发生在两个时点。若原理图已变更，请重新捕获。需要当前 PCB 的原生 DRC 时，用 `pcb.drc` 的 `mode:"run"` 启动检查，查看完成状态和违规总数；继续看明细用 `mode:"last"` 和同一 `batch_id`。历史缓存的 `passed` 为 `null`。
