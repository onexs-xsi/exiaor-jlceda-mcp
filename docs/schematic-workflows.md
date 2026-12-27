# 桌面原理图操作指南

要给一条已有导线绕开文字，先读出两端坐标和引脚，再画出替换路径。要移动器件，则要先找齐它接触的**所有导线**。两种操作用同一个预览和执行流程，核对的对象不同。

本文用于桌面 EDA 中已打开的原理图，包括在线工程和离线工程。手动切到目标图页，执行期间保持这个标签处于活动状态。坐标沿用编辑器读数，**每单位 10 mil（0.254 mm）**，角度单位为度。示例是独立场景，请将工程名、图页 ID、对象 ID、网络名及坐标换成本次读取的实际值。

## 1. 定位工程和图元

下面的 JSON 是工具参数。除写操作特别标明外，用 `eda_read`。先查 `project.documents`，从 `editor.project_id` 和 `active.id` 确认工程和活动页。

```json
{"id":"project.documents","args":{"project":"示例电源板","kind":"page","limit":10}}
```

同名工程打开了多个窗口时，从 `editor.windows` 核对窗口，给查询、预览和模块请求带同一个 `window_id`。以下图页读取示例省略重复的身份字段。实际操作建议每次都带 `project_id` 和 `page_id`，避免切换标签后读到其他页。

```json
{"id":"schematic.page","args":{"project":"示例电源板","project_id":"<project-id>","page_id":"<page-id>","view":"components","designator":"R1","include_revision":true}}
```

准备修改时，给 `schematic.page` 加 `include_revision: true`。查询会在读取前后对照图页源，成功时返回 `revision`。把这个值作为 `schematic.preview` 顶层的 `expected_revision`，和 `change` 放在同一级。文档变化后请重新读取、核对目标并制定新计划。查询默认仅取所选视图，不附加修订。修订只约束文档内容，不锁定选区或其他标签。

用返回的 `items[].id` 查询引脚。器件在图页上的 `id`、引脚的 `pin_id`、显示编号 `number` 和系统库 `device_id` 各有用途。引脚 ID 在所属器件内识别，接线时要一起带上 `component_id`。

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"pins","component_id":"<part-id>"}}
```

按原网络名列线，再核对具体接触。`line` 每四个数是一条独立的 `[x1,y1,x2,y2]` 线段，同一对象可包含多段。修改用的 `points` 则是按走向排列的顶点。两者不能直接互抄。

### 从已有导线引出一至八条 T 形分支

在中控台的导线行选择“引出分支”，或用 `schematic.preview` 的 `change` 提交下列结构。请用实际导线、网名、坐标和新接入的引脚替换示例。首点是旧线段内部的分接点，末点是空闲引脚的精确位置，单位为 10 mil。

```json
{"kind":"drawing","edit":{"kind":"branch_wire","id":"wire1","net":"SIG","points":[[50,20],[50,40],[70,40]],"pin":{"component_id":"part3","pin_id":"p1"}}}
```

原导线须位于单页原理图，为独占网名、两端各接一个引脚的简单正交路径。图页上的其他网络可以有端口或电源标志。其身份、名称和位置须可核实，且须避开原导线和拟增分支。同名、仅大小写不同或别名不明的标记会阻止操作。

要把同一网再接到其他引脚，在 `edit` 中附加 `additional_branches`。例如原导线从 [10,20] 到 [90,20]，下例一次分出上下两路。各分支均从原线段内部起步，不能从另一条新支路起步。

```json
{"kind":"drawing","edit":{"kind":"branch_wire","id":"wire1","net":"SIG","points":[[50,20],[50,40],[70,40]],"pin":{"component_id":"part3","pin_id":"p1"},"additional_branches":[{"points":[[30,20],[30,10]],"pin":{"component_id":"part4","pin_id":"p2"}}]}}
```

每条分支含 2～16 个顶点，必须垂直引出，不能碰到其他分支、其他引脚、主线的其他位置或另一根导线。核对预览中的 `tap`、`pins`、`new_contact`、附加分支及 `expected_segments` 后再决定是否执行。一次原生修改保留原导线 ID 和网名。回读要求宿主和图页源都保留各分接点的分段，若结果不明须停止并复核。形状一致仍需核对网表与 DRC。

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"wires","net":"SENSE"}}
```

```json
{"id":"schematic.audit","args":{"project":"示例电源板","issue":"pin_contact","id":"<wire-id>"}}
```

名称相同的线可能不接触。坐标相交也可能没有结点。核对 `items`、`total` 和 `next_offset`。还有下一页时，把 `next_offset` 作为 `offset`，其余筛选条件保持一致。改图后从第一页重新查。

## 2. 预览一次，确认一次

例如，原线是一条从 `[2,0]` 到 `[10,0]` 的水平线。要使它从上方绕行，保留两端和原来的引脚接触，先提交完整的新路径。

```json
{
  "id": "schematic.preview",
  "args": {
    "project": "示例电源板",
    "project_id": "<project-id>",
    "page_id": "<page-id>",
    "change": {
      "kind": "drawing",
      "edit": {
        "kind": "reroute_wire",
        "id": "<wire-id>",
        "net": "SENSE",
        "points": [[2,0],[2,5],[10,5],[10,0]]
      }
    },
    "save": false
  }
}
```

1. 核对返回的工程、图页、`before`、`revision` 和完整的 `request`。这个例子要查 `before.ends`、`before.pins` 和旧线段。确认新路径经过的区域没有第三个引脚、其他导线或网络标记。
2. `save:false` 把修改留在当前编辑器。`save:true` 会请求保存整个当前文档，可能包含原有的其他未保存更改。计划内要保存时，先核对 `save_evidence`。改动保存选项后需要重新预览。
3. 确认本次变更后，用 **`eda_write`** 调用 `schematic.apply`。将上一步的 `plan_id` 和 `request` **整项原样复制**到 `args`。下例展示字段位置，`request` 须用实际返回的完整对象替换，包括宿主选窗字段及预览补齐的默认参数。

```json
{
  "id":"schematic.apply",
  "args":{
    "plan_id":"<plan-id>",
    "request":{
      "project":"示例电源板",
      "project_id":"<project-id>",
      "page_id":"<page-id>",
      "change":{"kind":"drawing","edit":{"kind":"reroute_wire","id":"<wire-id>","net":"SENSE","points":[[2,0],[2,5],[10,5],[10,0]]}},
      "save":false
    }
  }
}
```

计划有效期十分钟，每个编号只能执行一次。预览后切了窗口、改了图、过了有效期或调整了参数，都应重新核对目标并预览。想放弃仍未开始的计划，可以用 `eda_write` 提交下面的请求。它无法中断已开始的变更。

```json
{"id":"operation.cancel","args":{"plan_id":"<plan-id>"}}
```

以下写入示例只列预览参数中的 **`change.edit`**。一次用一段替换 `edit` 的内容，外层始终保留 `"kind":"drawing"`、当前工程和页身份、明确的 `save`。每次都先重新预览。想查完整字段，用 `eda_schema` 传 `{"id":"schematic.preview","kind":"extend_wire"}`，替换为所需动作名。

## 3. 延线、带线移动与网络编辑

### 从两颗器件的引脚号直接接线

分别用 `schematic.page` 的 `pins` 视图读取两个**已放置**器件。按器件原语 ID 和字符串脚号选唯一的脚。同一单元出现重复脚号时，先核对符号；额外提供 `pin_id` 也不会替你消除歧义。下例的两端不在同一水平或竖直线上，选择从第一脚先水平再竖直。

```json
{
  "kind":"connect_pins",
  "from":{"component_id":"<r-id>","number":"2","pin_id":"<r-pin-id>"},
  "to":{"component_id":"<c-id>","number":"01"},
  "net":"RC_OUT",
  "first_axis":"x"
}
```

- 按编辑器实测的引脚位置接线，脚号保留前导零。`connect_pins` 和接线清单允许引脚端点及 `first_axis` 生成的折点落在整数或半格位置。每单位 10 mil，半格为 5 mil。例如从 `[2,0]` 先水平接至 `[698.5,5.5]`，折点为 `[698.5,0]`。不接受 `10.25` 一类更细的坐标，不要四舍五入。
- 水平或垂直直连省略 `first_axis`。两端都不对齐时选 `"x"` 或 `"y"` 指定第一段方向。自行指定路径时省略 `first_axis`，改用 `"via":[[12,0],[12,8]]` 这样的绝对折点，按顺序给出 1～14 个，首尾由宿主补入。手填 `via` 折点和普通 `add_wire.points` 仍限整数。逐段横竖交替，不能折返、自交或碰到第三个引脚。
- 预览时核对 `before.terminals` 和 `before.wire.points`。执行时重新读取引脚并核对完整路径，写后要求图页源和导线清单的线段逐段吻合。若编辑器吸附到不同落点或折点，保存前发现即停止，保存后发现则保留保存回执并报告结果未知。先复核当前图页和操作记录，不自动重放。
- 仅支持单页原理图上两个不同普通器件的空闲引脚。新网名用 1～128 个 ASCII 字母、数字或 `_ + - .`，拒绝同名、大小写碰撞、禁连引脚、现有导线接触和歧义数据。图上已有其他网络的标志或端口时，只有能核实名称、独立位置和所属关系，并且避开新线路，才可继续。用 `add_wire` 的源记录、接触检查和读回规则。工具不自动绕开器件外框和文字。
- 若图页源中仍有该针的 `NO_CONNECT` 属性，接线清单、`connect_pins` 和 `add_wire` 会按局部引脚 ID、落点和已声明的针号核对。清除后保留的 `no` 可与未禁连的引脚匹配。`yes`、重复标记或数据矛盾会阻止该接点，先查看 `schematic.page` 的 `no_connect` 视图。不同器件共用局部引脚 ID 时，按图页坐标区分。
- 先看 `before.terminals` 两端的脚号、实际引脚 ID 和 `point`，再审阅 `before.wire.points`、`before.wire.pins` 和网名。若线段穿过不希望占用的区域，改折点并重新预览。执行后按新导线 ID 回读，交叉核对引脚接触和网表。

### 改折点或延长悬空端

上面的 `reroute_wire` 适合改折点。端点顺序可逆，两个原端点、引脚身份和网名均需保留。`extend_wire` 只给**新增的部分**。第一个点必须是旧线的空闲端，最后一点可悬空，也可声明一个普通器件引脚。假设旧线到 `[8,0]` 为止，准备延伸到 `[10,0]` 的引脚。

```json
{"kind":"extend_wire","id":"<wire-id>","net":"SENSE","points":[[8,0],[10,0]],"pin":{"component_id":"<part-id>","pin_id":"<pin-id>"}}
```

若只延到空点，省略 `pin`。先看 `before.free_end` 和 `before.new_contact`，再沿 `before.expected_points` 核实接好后的**整根**线路。`before.expected_segments` 用于比较线段集合，其排列可能与走线方向不同。用户给出的路径要求逐段横竖交替，共 2～16 个顶点。`extend_wire` 可把最后一条直线与同向延长段合并。

假设原路线为 `[2,0] → [8,0] → [8,6]`，左端连着同名电源标志。下例把空闲端先向上延长到 `[8,10]`，再向右折到 `[16,10]`。第一段与旧末段同向，预期整根路径是 `[[2,0],[8,0],[8,10],[16,10]]`。

```json
{"kind":"extend_wire","id":"<wire-id>","net":"SENSE","points":[[8,6],[8,10],[16,10]]}
```

- 原线可由若干正交段组成。按实际端点还原先后次序，允许同一直段被拆成多条记录。必须能确定一条首尾连续的简单路径。分支、闭环、断开的子路径、相交、重叠、折返或触及其他导线都会阻止编辑。
- 从 `before.markers` 核对固定端口或电源标志的原语 ID、类型、网络、位置和标签来源。它只能留在同名线原有的独占端点。不能从标记端继续延长、在中途接入标记、改绑另一端或把它移开。改后复核导线原 ID、网名、固定标记和两端引脚。要在空白区建立独立路径，使用 `add_wire` 和明确的 `pins`。

### 移动、旋转或镜像带线器件

先在 `components`、`pins`、`wires` 和 `schematic.audit` 里核实原点、镜像、绝对角度、引脚和线段。假设镜像关闭，器件原点在 `[0,0]`，角度为 0°，唯一接线引脚在 `[2,0]`，另一端固定在 `[10,0]`。将原点移至 `[0,4]` 并逆时针转至 90° 后，预计引脚到 `[0,6]`。

```json
{
  "kind":"move_connected_part",
  "id":"<part-id>",
  "x":0,"y":4,"rotation":90,
  "wires":[{"id":"<wire-id>","net":"SENSE","points":[[0,6],[10,6],[10,0]]}]
}
```

- `x`、`y`、`rotation` 都是绝对目标。角度取 0、90、180 或 270，省略 `mirror` 时保留现有镜像。声明 1～16 根相关线，每根都要给完整新路径。对照 `before.routes` 的 `moving_pin_id`、`new_pin`、`fixed_end` 和 `pins`。
- 切换镜像时给绝对目标，例如 `"mirror":true` 表示最终开启。先核对 `before.target_mirror` 和 `before.mirror_evidence.pins`。切换时须能在系统库定位同一器件、符号和单元，所有脚号唯一，库中每个引脚经过当前角度和镜像投影都与实测坐标精确吻合。目标投影也需和按实测坐标算出的新位置一致。私有符号、库身份不全、缺少几何或投影有误差时会停止。保持镜像时无需这次额外的库核对。
- 单单元符号允许宿主省略默认单元名。多单元符号需核对当前单元与几何数据返回的单元，即使两个单元的针号和坐标完全相同。符号或库标识明确不一致时停止。
- 每根线只允许一个端点跟随同一个引脚，另一端固定。若固定端是同名端口或电源标志，核对 `before.routes[].markers` 里的标记原语 ID、位置、方向和名称。编辑器若连带移动标记，复核会中止。旧路径和新路径都要独立，连调整过程中可能短暂接触其他对象的方案也会被拒绝。未声明的其他引脚仍须保持无新接触。先移动器件，再按 `wires` 的顺序改线。不要把并行修改的顺利完成当作前提。
- 单用 `update_part` 改位姿时，会核对实际移动的引脚。旧位置与目标位置均须避开已有导线、其他器件引脚和网络标记。不能核对时返回 `part_pose_contact`。要保留已接导线，请用 `move_connected_part` 给出线路 ID 和完整新路径。仅修改属性、名称或位号无需移动引脚。
- `remove_part` 按当前页的图元标识删除。新放置的器件可能尚未分配 `Unique ID`。图页源、单项查询、器件清单和直属属性都明确返回空字符串时，仍可按精确图元及其归属核对。对于刚放置、源位号明示为 `null` 的器件，还需清单、单项及直属属性共同确认 `R?` 一类的待编号位号。仅在此情况下，允许原生接口额外返回一项未落在图纸上的默认 `PCB Layer`，并核对默认值、归属及引用。删除后还会复查单项、器件清单与直属属性。属性缺失、锁定或内容冲突会停止操作。删除后，若宿主将后续记录的 `ticket` 重新连续编号，只有两次完整图页都从 1 连续编号、其余图元顺序和标识不变、记录正文完全相符时才接受。
- `add_part` 的保存前读回还会比较放置前已有的图页记录。新实例与其直接属性以外的图元有增删或内容变化时，回执为 `unknown`，不会请求保存。此时先查当前页和已有操作回执，确认编辑器实际留下的内容。

### 当前原理图显式同网改名

用 `wires` 的 `net` 精确过滤并取完所有页次，列出每个线对象的 ID，包括空间上互不相连的同名线。另查新名称是否已使用。单独一条独立线的改名可用 `rename_wire`。

```json
{"kind":"rename_net","net":"SENSE","new_net":"ADC_IN","wire_ids":["<wire-id-a>","<wire-id-b>"]}
```

一根线可以在不同线段上挂有多条 `NET` 属性。核对其中唯一的非空名称，隐藏的非空名称同样有效。另有值为 `""` 的可见记录时，需要维持其 ID、位置、显示设置和空值。在 `before.wires[].net_label` 查看有效名称的 `id`、`value_visible` 和空记录数 `empty_siblings`。延长、改折点看 `before.net_label`，带线移动看 `before.routes[].net_label`。遇到两个非空标签，即使显示同名也先停下核对。

`rename_net` 限活动页所属原理图仅有这一页。`wire_ids` 要求 1～32 个不同的 ID。旧名和新名各 1～128 个 ASCII 字母、数字或 `_ + - .`，不能只改变大小写。目标名须空闲。

若旧网还有端口或电源标志，用 `net_markers` 查完所有页次，核对类型、名称、源记录、方向和所属导线，再把这些对象的**全部原语 ID** 列入 `marker_ids`。最多 32 个，无同名标记时可省略。下例有两条独立线和一个端口。

```json
{"kind":"rename_net","net":"SENSE","new_net":"ADC_IN","wire_ids":["<wire-id-a>","<wire-id-b>"],"marker_ids":["<port-id>"]}
```

- 比对 `before.wires` 和 `before.markers`，逐项确认 `wire_id` 绑定。每个声明的标记须位于同名线的独立自由端，不能和引脚、其他标记或其他导线重合。无关标记有可核对的其他网名且不触及选定导线时保留。目标网已存在、标签归属不明、分支交叠、遗漏标记或编辑器没有提供可核实的标记写接口时会拒绝预览。
- 观察 `before.markers[].labels`。电源标志常有两条同名属性，隐藏的 `Global Net Name` 和可见的 `Name`。两条都要与器件网络名和原生属性读数相符。有单条 `NET` 记录的端口按对应记录核实。只改可见文字可能留下原网名；缺项、重复、混合来源或别名冲突时停止。
- 先按 `wire_ids` 顺序改线，再按 `marker_ids` 顺序改标记。每一步核实名称和其他对象。若编辑器连带改动了第二个对象，立即停止。部分对象此时可能已改名。不要直接重试，先按新旧名称回读两份导线和标记清单。另查别名、全局网和实际网表。这里不能跨页改名。

### 在已有导线端点添加或移除电源标志

先用 `schematic.page` 的 `wires`、`pins` 和 `net_markers` 视图，核对**同页、同名、同端点**。下面两段分别作为 `change.edit`，各自预览和确认。以一条名为 GND、从 `[20,0]` 引到自由端 `[20,-10]` 的导线为例。

```json
{"kind":"add_net_flag","identification":"Ground","wire_id":"<wire-id>","net":"GND","x":20,"y":-10,"rotation":0,"mirror":false}
```

- `identification` 可填 `Power`（电源）、`Ground`（地）、`AnalogGround`（模拟地）或 `ProtectGround`（保护地）。`rotation` 用页面读数 0、90、180、270，默认 0，`mirror` 默认 `false`。0 度电源标志朝上、地标志朝下。坐标是线端接点，单位 10 mil。空页先画一条带明确网名的独立导线。
- 预览检查 `before.endpoint`、`segments`、`pins` 和 `other_same_net_objects`。只在单页原理图上处理独立正交导线，网名取现有 `NET`，限 1～128 个 ASCII 字母、数字和 `_+.-`。线中间、引脚重合端、分支交叉、同名证据有冲突或目标被锁定时停止。加标志可能改变全局连通，另查实际网表和 PCB 关联。
- 执行后按网络名重查 `net_markers`。核对新 `id`、`wire_id`、坐标、方向、镜像和源标签。四种标志分别核对原生符号与器件名称 `Power-5V`、`Ground-GND`、`Ground-AGND`、`Ground-PGND`。自定义映射、未知符号或原生属性不齐时可能已创建但无法确认，先回读，避免重复放置。

```json
{"kind":"remove_net_flag","id":"<flag-id>","net":"GND","wire_id":"<wire-id>"}
```

先核对 `before.marker` 和 `before.identification`。仅移除同名线端点上的一枚已识别电源标志及其九条标准自有属性。附加自定义内容、类型为网络端口或属性与源归属不符会被拒绝。回读时核对标志及其属性均已消失，导线、网名、相邻引脚和其他页面对象仍在原处。仅容许所选导线的 `NET` 与 `Relevance` 属性层序同步变化一格。若编辑器顺带改名、移动或清理别的对象，先查看回执和当前图页，再决定如何处理。

### 定位并移动网络端口和电源标志

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"net_markers","net":"SENSE"}}
```

检查 `id`、`type`、`x/y`、`rotation`、`mirror`、`label_keys` 和 `source_matches`。`wire_id` 只在观察到一条同名线的明确端点时给出。若为 `null`，先查 `wire_contacts`、网络名和所有相关线段。

```json
{"kind":"move_net_marker","id":"<marker-id>","net":"SENSE","wire_id":"<wire-id>","x":20,"y":0,"rotation":90,"mirror":false}
```

目标限同一根显式导线的自由端点。可在当前端点调整朝向，也可移到另一空端。端点被普通引脚占用、存在其他标记或线段交叉时停止。保留原网络、符号和对象身份，不请求改变端口方向、标志类别或其他图页。文字位置单独通过 `adjust_annotations` 调整。跨页连通和端口方向需另查。

## 4. 禁连、位号与标注

### 找到并核对禁连引脚

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"no_connect","component_id":"<part-id>","marked":false}}
```

`marked:false` 只列出明确未标记的普通器件引脚。改成 `true` 查看已标记的引脚，省略则也返回状态未知的行。要按局部引脚 `id` 过滤时同时传 `component_id`。用 `number` 的原字符串，保留前导零。检查 `marker.state` 是否能识别归属，`wire_contacts` 为 `null` 时无法核实线段接触，`other_observed_pins` 只统计本次检查范围内的重合引脚。

```json
{"kind":"set_no_connect","component_id":"<part-id>","pin_id":"<pin-id>","number":"01","marked":true}
```

只允许切换一个普通器件的孤立引脚。`true` 加禁连标记，`false` 清除。遇到重号、坐标与其他引脚或导线重合、宿主没有可写引脚对象，或标记的归属、编号与源记录不能互证时停止。当编辑器以 `NO_CONNECT` 属性记录禁连时，核对原生引脚 ID、坐标、属性值和引脚的 `noConnected`。清除禁连时该属性可能保留为 `no`。`marker.state` 的 `identified` 表示属性归属明确，是否禁连请看 `no_connect`。独立标记缺少归属或多个标记录入冲突时会阻止预览。不能用空白点坐标代替引脚 ID。


### 批量改位号

按 `components` 的 `id` 和 `designator` 逐项声明，`from` 必须与当前位号完全相同。

```json
{"kind":"renumber_parts","items":[{"id":"<r1-id>","from":"R1","to":"R21"},{"id":"<unassigned-r-id>","from":"R?","to":"R22"}]}
```

一次 1～32 项，限单页原理图上的普通器件。保留 1～16 个英文字母的原前缀，目标尾号为 1～9 位正整数字符，不能带前导零。旧位号可为编辑器实际显示的 `R?` 一类占位符，仍须给准确实例 ID。原有位号冲突、目标已占用、在同组内对调位号或只有部分器件的身份能核实，都会中止。读回时按实例 ID 查新位号，另查 BOM、PCB 关联及是否仍有重复。

### 调整已有标注的位置与显隐

先找标注的父对象。器件支持 `Designator` 和 `Name`；导线支持大写 `NET`。用器件或导线的 ID 作为 `parent_id`。省略 `key` 可查看这个父对象能读到的全部上述字段。

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"annotations","parent_id":"<part-id>","key":"Designator"}}
```

对照返回的 `key`、`value`、`x/y`、`rotation`、`key_visible` 和 `value_visible`。显隐值为 `null` 时没有明确的布尔观测。若 `unique_key`、`source_matches`、`owner_value_matches` 或 `unlocked` 为假，先检查标签重复、占位值、位置偏差、锁定和分组。要查看某条标注本身，可以加 `id` 过滤。

```json
{
  "kind":"adjust_annotations",
  "items":[
    {"parent_id":"<part-id>","key":"Designator","x":30,"y":10,"rotation":90},
    {"parent_id":"<wire-id>","key":"NET","key_visible":false,"value_visible":true}
  ]
}
```

编辑时以 `parent_id` 和 `key` 唯一定位，`before.items` 显示具体标签。位置成对给出；角度取四个直角方向。`key_visible` 控制字段名，`value_visible` 控制字段值。省略的项保留当前设置。一次 1～32 项，父对象和键的组合不可重复，已有值保持原样。要改变位号内容用 `renumber_parts`，要改变网络名先核对网络范围；`replace_text` 只适合独立文字。

## 5. 检查位置并批量调图

先在 `texts` 或 `graphics` 取文字、圆、三点圆弧、矩形和多边形的 ID。若想避开某个器件，用 `bbox` 查询它的范围。如需给一组标注留空间，用 `placement` 查给定区域周围还有什么。

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"bbox","id":"<part-id>"}}
```

```json
{"id":"schematic.page","args":{"project":"示例电源板","view":"placement","bounds":[40,20,120,75],"margin":5,"limit":20}}
```

`bounds` 依次是 `[最小X,最小Y,最大X,最大Y]`。查询区域必须有正面积。`margin` 向四周各扩展指定的非负整数距离，接触边沿也算候选。核对返回的实际 `area`、`items` 和 `coverage`。`bbox` 可出现 `bounds:null`，表示暂时无法量到范围。

| `basis` | 可以据此判断什么 |
| --- | --- |
| `native` | 编辑器给出了数值有效的原生包围盒。 |
| `geometry` | 用可直接读取的顶点或图形尺寸估算，未计线宽。 |
| `pins_and_anchor`、`anchor` | 只观察到引脚范围或定位点，器件本体、完整字形可能超出。 |
| `unknown` | 只有身份或实测范围缺失。此类对象不产生区域重叠命中。 |

`coverage.incomplete`、`boxes`、`missing_apis`、`excluded_frames` 说明已列对象的覆盖情况。区域检查略过图框，长折线的外框可能包含空地；属性、未列的类型和符号内部图形可能未被观察。即使 `total:0`，也需要到图页核对器件本体、文字、端子和走线。

### 一组新建文字和示意图形

```json
{
  "kind":"add_graphics",
  "items":[
    {"shape":"rectangle","x":45,"y":70,"width":40,"height":20},
    {"shape":"text","x":50,"y":60,"rotation":0,"text":"电流检测"},
    {"shape":"circle","x":105,"y":50,"radius":6},
    {"shape":"polygon","points":[[45,25],[55,35],[65,25]]}
  ]
}
```

每组按输入顺序新建 1～32 个独立图元，无需提供 ID。文字内容必填，最多 512 个字符，角度为 0、90、180 或 270。矩形用左上角和正尺寸，圆用圆心和正半径。图形折线给出 3～64 个顶点，相邻点不能重合。图形不产生电气连接。编辑前自行检查文字遮挡、重复放置和空间冲突。

每新增一个图元就核对新的 ID、源记录和原生几何。检查 `primitive_ids`，它按请求顺序只列已核实的 ID。中断时下一项也可能已经写入。先在 `texts`、`graphics` 和当前图页中逐项核对，不要整组重发。

### 设定字号和绘制圆弧

文字支持 `font_size`（原生字号，整数 1～1024）、`bold`、`italic` 和 `underline`。不传的样式在新建时沿用编辑器默认值，在修改时保留当前值。只修改内容可用 `replace_text`。修改样式时，先用 `schematic.page` 的 `texts` 视图读取原点、绝对角度和现有样式，保留不需要移动的坐标。返回的 `null` 表示未取得显式值。

可以在同一条 `add_graphics` 或 `update_graphics` 请求中指定三点圆弧。依次提供起点、弧线上经过的参考点和终点，三点必须互异且不共线。参考点不是圆心。坐标每单位 10 mil，图形不参与电气连接。已有弧线的三个点可从 `graphics` 视图获得。需要删除时，在 `change.edit` 填写 `{"kind":"remove_arc","id":"<圆弧原语 ID>"}`。核对预览中的起点、参考点和终点。只允许删除未锁定且独立的圆弧。读回会检查该 ID 是否仍存在，以及其他源记录是否改变。

```json
{
  "kind":"add_graphics",
  "items":[
    {"shape":"text","x":320,"y":530,"rotation":0,"text":"电源","font_size":17,"bold":true,"underline":true},
    {"shape":"arc","start":[350,400],"reference":[400,450],"end":[450,400]}
  ]
}
```

把这种组合交给 `schematic.preview` 时仍使用 `change.kind = "drawing"`。若改为 `update_graphics`，给每一项补上当前图页内的 `id`。变更保留未指定的文本内容和其他样式。

### 调整已有图形

```json
{
  "kind":"update_graphics",
  "items":[
    {"shape":"text","id":"<text-id>","x":50,"y":40,"rotation":90},
    {"shape":"rectangle","id":"<rect-id>","x":45,"y":70,"width":40,"height":20},
    {"shape":"circle","id":"<circle-id>","x":105,"y":50,"radius":6},
    {"shape":"polygon","id":"<polygon-id>","points":[[45,25],[55,35],[65,25]]}
  ]
}
```

`update_graphics` 只改当前页上指定的独立图形，每组 1～32 个不同的 ID。文字可选传 `text` 替换内容，省略则保留；提供绝对位置和四分之一圈角度。矩形从左上角定位，要求未绑定图页、未旋转、尺寸为正且能容纳已有圆角。圆按圆心和正半径定位。多边形提交完整的 3～64 个顶点，相邻点不能重合。先删去示例中不需要的行。图框、分组和锁定图形、导线、器件内部图形不可当作普通图形修改。若某一项没有实际变化，整组预览会被拒绝。

### 放置当前工程库已有的器件

要复用当前工程中的器件定义，先用 `parts.libraries` 确认当前窗口唯一可用的 `role=project` 库，保留其 `library_id`。再用 `parts.assets` 查找、`parts.asset` 逐项核对同库 `device` 的 ID、料号、符号和封装。将这些值填入 `schematic.preview` 的 `change`。以下仅示意字段，位置单位为 10 mil。

```json
{
  "kind":"add_part",
  "library_id":"<当前工程库 ID>",
  "device_id":"<同库器件 ID>",
  "expected_part":"C123",
  "x":120,
  "y":80,
  "rotation":90,
  "mirror":false
}
```

- 省略 `library_id` 才使用原有的系统库流程。显式填写时仅接受当前工程库的精确标识，不接受 `null`、系统库 ID、个人库或名称别名。若两库标识不可区分、元数据所属库不符，或只能按 [工程几何范围](parts-binding.md) 查询，请停止。不会改查其他库或写入库定义。模块与换件仍使用系统库候选。
- 料号须为器件实际的大写 C 编号。多分部须指定 `sub_part`，器件和普通元件符号公布的单元列表须一致。限有明确同库符号、封装的器件，选定单元须有 1～512 个可唯一识别的引脚，每个脚号都须在封装普通焊盘中找到。此项不能证明封装适配，需另查焊盘映射。几何接口可不返回库 ID，但对象 ID 必须准确，显式返回的库不能冲突。
- 预览核对 `before.library_id`、`device_id`、`symbol_id`、`footprint_id`、`pin_numbers` 和 `project_evidence_sha256`。摘要绑定选定器件属性、关联、分部、符号和封装几何。执行前会复查这些证据。请按第 2 节原样提交计划，首次核对建议使用 `save:false`。
- 读回要求实例报告与预览相同的工程库和三个对象 ID，核对图页源中的器件、符号和料号，以及实际脚号和落点。宿主若另建对象 ID，不按名称认定成功。成功回执的 `project_footprint_source` 为 `present`、`empty` 或 `absent`，分别表示图页源中的封装属性明确相符、值为空或没有该属性。后两种情况仍须由实例明确报告封装 ID、库和名称，且同库定义和几何复核一致。遇到重名属性、证据变化或缺针，保存前发现即停止，已派发的操作可能已经放置器件，请先查 `operation.status` 和当前页。

## 6. 用 repeat 等距放置多组器件

`schematic.module` 使用系统库 ID 和对应料号。先用 `parts.search`、`parts.inspect` 确认 `device_id`、`expected_part` 和单元，多单元器件另给精确的 `sub_part`。系统库查询可能联网。

```json
{
  "id":"schematic.module",
  "args":{
    "project":"示例电源板",
    "project_id":"<project-id>",
    "page_id":"<page-id>",
    "origin":[100,200],
    "parts":[
      {"alias":"left","device_id":"<system-device-id>","expected_part":"C25804","at":[0,0]},
      {"alias":"right","device_id":"<system-device-id>","expected_part":"C25804","at":[40,0],"rotation":90}
    ],
    "repeat":{"count":3,"step":[0,80]},
    "placements":[],
    "save":false
  }
}
```

- `origin` 是第一组的绝对原点。`at` 是器件相对该组原点的偏移，`step` 是相邻两组原点的偏移。`count` 包含第一组，允许 2～16 组，共计至多 64 个放置点。步长不能两轴都为零。模板别名中不能出现 `@`。所有位置必须不同。
- 示例依次生成 `left`、`right`、`left@2`、`right@2`、`left@3`、`right@3`。按 `expanded_parts` 核对每项绝对坐标和方向。不同原点仍可能发生图形重叠。先用 `placement` 查看候选区域，再做目视核对。
- 用 `step`、`request` 和 `plan_id` 检查当前唯一待执行步骤。确认后只执行这一项。按 `primitive_id` 读回位置和料号，按前缀补入 `placements`，再用更新后的参数调用 `schematic.module`。

```json
{"placements":[{"alias":"left","primitive_id":"<id-of-left>"},{"alias":"right","primitive_id":"<id-of-right>"},{"alias":"left@2","primitive_id":"<id-of-left-copy-2>"}]}
```

上段是回填字段。保留 `parts`、`origin`、`repeat` 和图页身份原值，不把 `expanded_parts` 再当成 `parts` 传入。省略已有绑定会碰到占位保护。`repeat` 只用于放置，不接受模板带线或既有 `wire_ids`。接线需另行声明两端和网络。`complete:true` 说明当前页与所有已绑定步骤匹配，不能据此证明先前操作是谁执行的或内容已经保存。

## 7. 执行后的核对与中断处理

用 `eda_read` 查同一计划的回执。连接超时、保存失败或结果未知时，**先停止后续写入**，保留原窗口、图页和完整计划编号。

```json
{"id":"operation.status","args":{"plan_id":"<plan-id>"}}
```

- `state:"verified"` 且 `verified:true` 表示当前编辑器读回通过。`saved:true` 表示宿主答复保存成功。若关心落盘效果，保存后重新打开文档再检查。
- 分组回执有 `planned_steps` 和可能出现的 `confirmed_steps`。例如一次带线移动先写器件再写两根线，计划共三步。若第二根线未能核实，检查器件、两根导线及引脚，包含那根没有确认的线。计数只覆盖已有读回证据，不能据此确定其余调用毫无作用。`primitive_id` 只标识主要对象。对照原预览和图页逐项核实其他 ID。
- `unknown`、`pending_or_unknown`、`save_failed` 或 `saved:null` 都需要查现场。编辑器可能已经移动器件、改了部分网名或调整了第一条标注。停止处不会自动回滚。先查回执、当前页和备份完整性，确定剩余对象后另做新预览。已开始的计划不要重发。
- 写后用相同身份字段重新读取 `schematic.page`。几何和禁连用 `schematic.audit` 核查，电气关系用原生网表和 DRC 交叉检查。位号变更还要检查 BOM 和 PCB 关联。保存前确认这张文档的其他待保存改动也可以一并保存。

```json
{"id":"schematic.netlist","args":{"project":"示例电源板","view":"pins","net":"SENSE"}}
```

```json
{"id":"schematic.drc","args":{"project":"示例电源板"}}
```

## 预览拒绝时先看哪里

| 现象或代码 | 下一步 |
| --- | --- |
| `page_changed`、`stale_plan`、`expired_plan` | 核对窗口、活动标签和身份。重读目标，再生成计划。 |
| `inventory_changed`、`inventory_unavailable` | 等图页稳定后重查。确认标签属于所选工程，编辑器能返回该页源记录。 |
| `connection_unavailable` | 检查源记录是否与实时线段、网络名、器件、引脚表一致。母线、结点、未能独立解析的网标或禁连记录可能使整页无法核对。 |
| `connection_conflict` | 检查隐蔽分支、旧自由端、线中间的引脚、相邻标记、重复接触和遗漏的器件接线。保留完整路径及原对象 ID。 |
| `net_scope`、`reference_conflict` | 核对所属原理图是否只有一页、是否漏列线或标记、标记是否有唯一空端和原生写接口、目标名有无占用、位号是否异常。 |
| `pin_route_conflict` | 核对两器件的引脚号唯一、坐标为整数、活动页作用域、新网名空闲和明确折点。检查禁连及第三方接触。 |
| `pin_flag_conflict` | 核对器件 ID、局部引脚 ID、显示编号、原有状态、禁连标记及周围线段。 |
| `artwork_conflict` | 检查父对象和键的唯一性、图元类型、可见性、锁定、图页绑定、坐标与既有尺寸。 |
| `save_scope_changed` 或保存范围无法确认 | 停止保存。回到编辑器核实所有待保存的内容和其他文档，确认保存意图后重新预览。 |

## 先核对一组已有器件之间的接线

在中控台使用「器件与引脚清单」，从器件行点「查看引脚」并读取。「记作起点」会记住本次读到的器件、引脚和图纸修订。点「选择终点器件」，再读取另一器件的引脚并点「接到此脚」。这些按钮只带入表单，需要手动执行读取。按需修改网名和路径，确认预检通过再点「带入第一条待处理接线」。可用「返回接线清单」修改原始参数。已验证写入后点「带回接线清单」，核对新增的导线 ID，再读取整组。中断时先查回执。

在 `schematic.page` 的 `pins` 视图取得两端的器件原语 ID、放置实例内引脚 ID 和原样编号。用 `schematic.connections` 一次检查 1–16 条互相独立的双端线路。当前页须是所属原理图的唯一图页。请求中每个引脚只能出现一次，每条线使用独立的新网名。下例中第一对引脚须水平或垂直对齐，第二对需要一个水平优先的拐点。

```json
{
  "project":"<工程名>",
  "project_id":"<工程 ID>",
  "page_id":"<活动图页 ID>",
  "connections":[
    {"from":{"component_id":"<器件 A>","pin_id":"<局部引脚 A>","number":"01"},
     "to":{"component_id":"<器件 B>","pin_id":"<局部引脚 B>","number":"2"},"net":"SENSE_A"},
    {"from":{"component_id":"<器件 C>","pin_id":"<局部引脚 C>","number":"3"},
     "to":{"component_id":"<器件 D>","pin_id":"<局部引脚 D>","number":"7"},"net":"SENSE_B","first_axis":"x"}
  ]
}
```

已确定所有折点时，用 `via:[[x,y],…]` 代替 `first_axis`，最多 14 个绝对折点，每个坐标单位为 10 mil。工具核对原生页源、已有导线、放置引脚、禁连状态和别名，再检查拟画路径之间的交叉、接触和重合。已有标志或端口须在独立位置或同名线的独占端点，不能与新网重名或接触新路径。总线、未知别名、重叠标记或其他无法核实的电气记录仍可能阻止预检。`coverage.resolved_paths` 给出能解析的路径数，`evaluated_path_pairs` 给出实际互查的对数。遇到阻碍，先查看每步的 `reason` 和 `conflicts_with`。步序从零开始。

只有 `state=ready` 才返回一条 `next`。将其参数原样交给 `schematic.preview`，逐项核对图页、引脚 ID、端点及折点与本次 `steps[index].before` 一致，再决定是否执行。预览参数包含本次图页修订、已核对窗口和 `save:false`。如果预览中的引脚或路径发生变化，应重新核对整组。每完成一条，将原生读回核实的导线 ID 按顺序追加到 `completed_ids`，使用原连接清单重新调用。不确定的写入先用 `operation.status` 和当前图页核对。同名同形的既有导线需要明确绑定 ID。`complete` 表示当前页观察到完整前缀；写入来源、持久化和电气规则需分别核实。

### 多图页换件前核对分部

在 `schematic.preview` 预览 `replace_part` 时，若当前父原理图还有其他页，工具会从系统库或当前工程库核实旧器件与其符号的准确标识及单元声明，再按位号查询每个兄弟图页的源记录。最多核对 24 张兄弟页。它也检查已加载图页中的重复位号或 Unique ID。查询不会打开图页。预览中的 `before.sibling_pages` 列出已查询的兄弟页 ID；未加载图页的全部 Unique ID 没有枚举。

遇到 `replacement_original_units` 时，请检查旧件是否有多个分部，或本地器件引用是否能追溯到对应符号。遇到 `replacement_sibling_scope` 时，可用 `schematic.interfaces` 按原位号逐页查明归属和重复记录。换件实际执行需要 `save:true`。执行结果未知时先用 `operation.recheck` 核对当前图页。
