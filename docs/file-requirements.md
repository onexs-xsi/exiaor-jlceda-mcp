# 按要求核对文件工程的器件与引脚

使用 `eda_read` 调用 `file.requirements`，一次提交 1 至 100 项条件。它直接读取本机 `.eprj3` 目录工程，既不改动文件，也不启动桌面编辑器。每项必须指定图页 UUID 和实际位号。不同图页即使出现相同位号和相同的图元 ID，也分别判定。

## 离线示例的核对结果

按[合成工程演示](file-manifest.md#用合成工程走一遍)运行脚本，可从 `renamed` 一次修订两页并生成 `batch`。接口页 J2 的 `Value` 由 `TEST-B` 改为 `TEST-C`，扩展页的网络由 `SIG` 改为 `SIG_EXT`。脚本先用 `file.review` 查三件实例的值，再向 `file.requirements` 提交九项要求。每个实例一项封装核对，加上每个引脚一项同页端点核对。

| 图页与位号 | 封装要求 | 引脚 01 | 引脚 02 |
| --- | --- | --- | --- |
| 接口页 J1 | 创建回执中的封装 UUID，标题为信号对 | 未接导线 | `SIG_MAIN` |
| 接口页 J2 | 同一封装 | `SIG_MAIN` | 未接导线 |
| 扩展页 J3 | 同一封装 | 未接导线 | `SIG_EXT` |

J1.02 和 J3.02 共用模板引脚，图面坐标也相同，仍需按各自图页核对。上述九项应全部吻合。脚本再单独要求 J2 的 `supplier_part` 为 `DEMO-02`。示例没有声明供应商料号，预期 `all_matched: false` 且该项为 `missing`。`Value` 不能代替供应商料号。

## 准备和提交清单

先用 `file.inspect` 查图页，用 `file.review` 的 `materials` 视图看器件字段，用 `file.connections` 的 `pins` 视图看 `part_id`、`number`、`contact` 和 `net`。这里的 `part_id` 指放置实例选用的分部标识。针号填 `number` 的文本值，不填引脚图元 ID。

下例核对一件器件的材料、一个引脚的网络，以及另一页一个引脚是否未接导线。请换成实际路径、标识和预期条件。可选的 `expected_source_sha256` 填此前的 `project.sha256` 或生成副本时的 `output_sha256`。

```json
{
  "id": "file.requirements",
  "args": {
    "path": "<工程目录绝对路径>",
    "checks": [
      {
        "kind": "material",
        "document_id": "page-a",
        "designator": "U1",
        "part_id": "unit-a",
        "supplier_part": "C12345",
        "manufacturer_part": "EX-01",
        "footprint_title": "SOT-23",
        "add_into_bom": "yes",
        "convert_to_pcb": "yes"
      },
      {"kind":"pin","document_id":"page-a","designator":"U1","part_id":"unit-a","pin_number":"01","net":"SIG"},
      {"kind":"pin","document_id":"page-b","designator":"U1","pin_number":"2","unconnected":true}
    ],
    "limit": 20
  }
}
```

同页同位号有多个实例时，可以用 `part_id` 限定分部。限定后仍有多个目标或位号归属不清时，工具不会择一通过。文本条件最多 512 个 UTF-8 字节，不能空白、含控制字符或使用内联数据。没有要求的可选项直接省略，不要用 null 代替。

## 材料条件

每项 `material` 至少指定下表中的一个字段。按实例 ATTR 原值优先、缺省时再查关联的 DEVICE.META.attributes。空值或相互矛盾的显式属性不能被模板值覆盖。

| 条件 | 读取及比较范围 |
| --- | --- |
| `supplier_part` | Supplier Part 料号原文 |
| `manufacturer_part` | Manufacturer Part 型号原文 |
| `footprint_id` | Footprint 引用的有效内嵌 FOOTPRINT 文档 UUID |
| `footprint_title` | 上述文档唯一有效的 META.title |
| `add_into_bom` | Add into BOM 属性 |
| `convert_to_pcb` | Convert to PCB 属性 |

两个标志字段只比较明确提供的 `"yes"`、`"no"` 或 JSON 布尔值。`"no"` 和 `false` 类型不同，不自动互换。未识别的标志表示、无效的属性或无法解析的模板都不能据此判定通过。输出 `fields` 逐字段列 `status`、`source` 和可用的 `actual`。即使属性吻合，也不能据此认定器件已加入生产 BOM、已放置在某块板上、封装适配或有库存。

## 引脚条件

每项 `pin` 要求明确的 `pin_number` 字符串。前导零有意义。选择以下一种条件。

- `net` 要求引脚在同页导线端点上，且所在端点组有唯一明确的网络名，与预期完全相同。网络名可以来自同一端点组的另一根导线。
- `unconnected: true` 要求文件中的几何证据支持该引脚未接导线。导线内点、重合引脚、无法解析的针号或不完整几何都不能当作空闲。

坐标每单位 10 mil。重号、无法确认的方向或不支持的连接图元会影响判定。相同网络名不会合并不同页或不相接的端点组。此处不求解隐式连接、层次网络、总线或实际电气悬空状态。需要查看详细证据时，在相同工程指纹下查询 `file.connections` 的 `contacts` 和 `issues`。

## 阅读结果

`summary` 和 `all_matched` 始终覆盖整份请求清单。只有每项均为 `matched` 时，`all_matched` 才为 true。它只表示本次列明的要求已满足。返回行按请求原顺序排列，`index` 从 0 开始。按 `next_offset` 续查时应保持同一清单并传入 `expected_source_sha256`。

| 状态 | 含义 |
| --- | --- |
| `matched` | 本项指定条件全部吻合 |
| `mismatch` | 有可比较的实际证据，和要求不同 |
| `missing` | 指定图页、位号、分部、字段、引脚或网络名缺失 |
| `conflict` | 图页或相关资料存在历史冲突，或目标端点组出现矛盾网络名 |
| `ambiguous` | 多个候选或其他歧义，无法唯一判定 |
| `unknown` | 材料、几何或编号证据不足，或超出支持范围 |

多字段结果按 `conflict`、`mismatch`、`missing`、`ambiguous`、`unknown`、`matched` 的优先级给出行状态。请同时检查字段级证据和有值的 `reason`。
