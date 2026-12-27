# 在桌面工程库中新建器件

`parts.create_preview` 和 `parts.create_apply` 用于设计一套**新**的单分部元件符号、矩形顶层贴片封装和器件定义。符号与封装共用端子编号，器件明确关联这两个新对象。不替换已有定义，不放置实例，不调用图页保存，也不向个人库或系统库发布。桌面库接口处于预览阶段，创建和源更新能力取决于当前工程与宿主。

## 先预览

用 `editor.windows`、`project.documents` 确认当前窗口、工程和活动原理图页。用 `parts.libraries` 核对 `role=project` 且 `status=available` 的选择器。当前支持的 `library_id` 为 `project`，不能填工程 UUID、元数据里的来源库或其他库。保持这个图页活动，关闭会影响库清单的其他编辑操作。

下面是 `eda_read` 的入参。将工程名称、两个 UUID 换成实际值。同名窗口还要在 `args` 内加入对应的 `window_id`。示例没有指定供应商料号，仅演示端子布局。

```json
{
  "id": "parts.create_preview",
  "args": {
    "project": "电源模块示例",
    "project_id": "工程UUID",
    "page_id": "活动图页UUID",
    "library_id": "project",
    "name": "双端示例_01",
    "designator": "U?",
    "body_width": 60,
    "body_height": 40,
    "pin_length": 20,
    "terminals": [
      {"number":"1","name":"IN","side":"left","direction":"input","pin_y":10,"pad_x":-40,"pad_y":0,"pad_width":30,"pad_height":45},
      {"number":"2","name":"OUT","side":"right","direction":"output","pin_y":-10,"pad_x":40,"pad_y":0,"pad_width":30,"pad_height":45}
    ]
  }
}
```

| 参数 | 含义和限制 |
| --- | --- |
| `name` | 1 至 64 字符，三类新对象同名。检查工程清单中的同名和规范化后大小写相同的名称。避免文件名保留标点、首尾空白和末尾点。 |
| `designator`、`supplier_part` | 位号模板为 1 至 8 个大写英文字母加问号。仅在料号明确时提供可选 `supplier_part`，大写 C 加数字，总长最多 32。不会查询或保证供应商规格。 |
| `body_width`、`body_height`、`pin_length` | 符号的一个单位为 10 mil。本体以原点居中，宽高为 2 至 10000 的偶数，向外引脚长度为 1 至 10000 的整数。 |
| `number`、`name` | 共 1 至 128 个端子。编号为 1 至 32 个英文字母、数字或下划线，保留前导零，大小写不区分重复。引脚名为 1 至 64 字符。 |
| `side`、`pin_y` | 左侧 `left` 或右侧 `right`。局部 Y 为几何接口的整数坐标，绝对值小于半高。同侧不得重合。预览的 `pin_rotation` 是引脚向外朝向，左 180°，右 0°。 |
| `direction` | 可选 `undefined`（默认）、`input`、`output`、`bidirectional`、`passive`、`power`、`ground`。 |
| `pad_x`、`pad_y`、`pad_width`、`pad_height` | 封装使用整数 mil。中心相对封装原点，范围 ±100000，宽高 1 至 10000。顶铜矩形焊盘无孔、零旋转，边界不能接触或重叠。 |

预览只读。核对返回的 `editor`、`page_id`、`library_id`、`request` 和 `layout`，特别留意符号与封装相差十倍的单位。示例中两个引脚连接点分别为 `(-50,10)` 和 `(50,-10)`，焊盘中心为 `(-40,0)` 和 `(40,0)`。搜索清单每类最多一万项，无法确认身份、名称冲突、清单重复或超过限制时停止。

## 确认后执行

桌面 4.1.140 可以从工程库读回新建的符号和贴片封装。画布保存后，工程库几何可能稍后才可读。工具会在原页短暂等待读回，期间不再绘制或保存。末步按同库的两项 UUID 关联。若停在 `bind_device`，没有取得可核实的器件 ID，请保留前两项标识，按下方说明核对。工程库的器件详情可能缺失或报错。此时只有清单中的项目归属、关联和要求的属性通过核对，才能报告清单证据。

**每个创建步骤都可能立即在工程库中生效。** 先取得明确授权，再用 `eda_write` 调用 `parts.create_apply`，只传上次预览的完整 `request` 和 `plan_id` 两个字段作为 `args`。计划十分钟内有效，在同一本地状态目录只能使用一次。不继续时可用 `operation.cancel` 取消尚未派发的计划。

执行前重新核对窗口、工程、原图页、工程库清单和计划，锁定本机工程操作并备份活动页原文。**备份只覆盖该图页，不能撤销库修改。** 创建后先核对新 ID、名称、归属和空模板，打开本次创建的符号、封装编辑标签。核对完整标签、工程库记录和空画布，写入图元后只请求保存对应的库图形。不会关闭标签。目标仍匹配时返回原图页。如果完全空白的封装尚无图层，会建立顶层铜层。已有图层却缺少可用顶层、存在未知图元或无法证明是空模板时停止。分别读回原文、引脚、焊盘和几何，通过后才创建器件。默认声明加入 BOM 和转入 PCB。

- `state=verified` 且 `verified=true` 表示此次观察到几何、编号、器件绑定和活动页均符合要求。`symbol_id`、`footprint_id`、`device_id` 为宿主返回的标识。`device_evidence=get` 表示读到了器件详情，`project_search` 表示详情缺失，改由当前工程库中精确匹配新 ID 的清单记录核对两项关联和属性。不会根据名称猜测。
- `saved=false` 表示没有显式保存活动图页。没有独立验证关闭重开后的持久化、印制板转入、制造间距、阻焊与钢网、文字避让、装配或电气正确性。创建回执不授权放置实例，放置前须另选目标图页、单独预览和确认。
- `state=unknown`、超时或缺少回执时，**不要重放或自动清理**。用 `operation.status` 和原 `plan_id` 查本机记录，按 `phase` 及已返回的 ID 回到同一工程库，人工检查同名对象和绑定。没有返回 ID 也不能证明未创建。仅在确认现状后决定如何补齐。`operation.recheck` 对此操作仅可核对原图页，不能证明工程库状态。若需复核已知的符号和封装，可用 `parts.binding` 的 `scope=project_geometry` 核对编号，另行确认归属与关联。

## 从明确的中断位置继续

在中控台查看本次创建的原始回执时，若结果未知、已返回的标识与中断阶段相符，且当前仍在原窗口和原图页，可点“带原设计预览续建”。这会把本次提交的设计原样带入新表单，只将 `continue_plan_id` 设为本次中断的计划号。端子顺序、编号中的前导零、名称和料号都保留。请先核实已有对象，再手动运行预览。

入口只在该次结果仍可核对时提供。它不会修改原来的 `unknown` 回执、自动运行预览或重放写入。能否续建仍由服务按本机记录、图页备份和当前工程库重新核实。离开该表单后，如需再操作，请使用自行保留的原始请求和下文步骤。

可先用 `operation.history` 按工程 UUID 找到 `operation=create_project_device` 的计划标识。历史列表只含摘要，不检查备份内容，也不能还原原始设计参数。请保留首次预览的完整 `request`。再用 `operation.status` 按 `plan_id` 查单条记录，核对 `state=unknown`、`backup_verified=true`、`recovery.revision_matches=true`、`result.phase`、对象 ID 和当前工程库。只有已有对象确属该次创建、下一步没有派发过，才可尝试补齐。已经成功完成的创建没有待补步骤。

| 已记录的阶段 | 必须保留的 ID | 可以继续的范围 |
| --- | --- | --- |
| `inspect_symbol` | 符号 | 核实尚未写入的符号空模板，首次写入后再建封装和器件 |
| `verify_symbol` | 仅符号 | 原样复核已写的符号，通过后再建封装和器件 |
| `inspect_footprint` | 符号、封装 | 复核符号和封装空模板，首次写入封装后再建器件 |
| `verify_symbol` 或 `verify_footprint` | 符号、封装 | 复核二者，不更新其内容，通过后再建器件 |
| `verify_device`、`verify_symbol` 或 `verify_footprint` | 符号、封装、器件 | 只复核现有定义与绑定，不再向库派发写入 |

1. 保持原窗口、工程、活动标签、图页和原文修订不变。取原预览返回的完整 `request`，在该对象内新增 `continue_plan_id`，值为**上次中断的完整计划标识**。若上次也是续作，请替换该字段。将整个对象作为 `parts.create_preview` 的 `args`。不要传 `null`，不要自行提供已有对象 ID 或修改设计来绕过核验。
2. 预览只读。服务会核对名称、位号模板、料号、本体、端子和排除已有对象后的原工程库清单。查看返回的 `continuation.phase`、`continuation.created` 与 `continuation.pending_source`。例如最后一项为 `symbol` 时，表示这次将首次写入已有符号的空模板。为 `null` 时不会再改写已创建对象的源，但仍可能新建缺少的对象。
3. 明确同意上表所列的剩余操作后，把**最新预览**的 `request` 和**新的** `plan_id` 原样交给 `parts.create_apply`。执行前会复查旧回执、新旧备份以及已观察的库内容。每份原回执在同一本地状态目录只能被接续一次，旧记录目录中会新建 `continuation.json` 指向新计划，原有意图和回执不变。新回执以 `continue_plan_id`、`continued_from_phase` 标明来源。

若中断在创建、写源或绑定的调用过程中，无法判断该次调用是否已生效，不允许继续。若续作再次中断，以**最新**回执核对。只有已确认推进到下一个可识别阶段，才能再次预览剩余步骤。失去回执、重复停在原阶段、对象被修改、备份缺失或已保留续作但结果未知时，均需回到原工程人工核查，勿删除本机记录或重放计划。
