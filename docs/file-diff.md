# 只读比较两份目录工程

用 `eda_read` 调用 `file.diff`，把原工程放在 `path`，把修订后的工程放在 `other_path`。两者均可填写本机目录或其中唯一的 `.eprj3` 入口文件的绝对路径。工具仅读取这两份文件工程，不启动 EDA，不生成文件。

## 查看修订前后的值

```json
{
  "id":"file.diff",
  "args":{
    "path":"<原工程绝对路径>",
    "other_path":"<修订后工程绝对路径>",
    "view":"revisions",
    "limit":20
  }
}
```

[离线示例](file-manifest.md#用合成工程走一遍)中可以用 `renamed` 和 `batch` 作比较。预期看到两条 `attribute` 差异，`changed_fields` 均为 `["value"]`。接口页 J2 的 `Value` 从 `TEST-B` 改为 `TEST-C`，扩展页导线的 `NET` 从 `SIG` 改为 `SIG_EXT`。用图页 UUID 和每侧 `fields.parentId` 核对归属。导线改名只需修改其属性，不一定会产生 `WIRE` 或 `LINE` 差异。

比较按文档类型、文档 UUID、记录类型和带类型的图元 ID 配对。数字 `1` 和文本 `"1"` 分开处理。每行 `change` 为 `added`、`removed` 或 `modified`，不存在的一侧为 null。存在的一侧含相对文件名 `file`、行号 `line`、有效数据的摘要与字节数、所在文档的冲突数量 `document_conflicts`，以及指定字段的 `fields` 对象。文件路径、历史和逻辑时钟单独变化不会产生有效数据差异。

| `category` | 比较对象 | 两侧 `fields` 中的常用原始字段 |
| --- | --- | --- |
| `page_meta` | 图页 META | `title`、`schematic`、`zIndex`，可核对标题、父图与页序 |
| `page_text` | 图页 TEXT | `value`、`x`、`y`、`rotation` |
| `attribute` | 图页 ATTR | `parentId`、`key`、`value` 等，含直接声明的网名 |
| `wire` | 图页 WIRE | `zIndex`、`locked`，`dots` 只标变化和省略 |
| `schematic_line` | 图页 LINE | `lineGroup`、`startX`、`startY`、`endX`、`endY` |
| `pcb_line` | PCB LINE | `layerId`、`netName`、端点、`width` |
| `pcb_via` | PCB VIA | `netName`、`viaType`、`centerX`、`centerY`、`viaDiameter`、`holeDiameter` |
| `pcb_string` | PCB STRING | `layerId`、`text`、`x`、`y`、`angle`、`mirror` |

图页坐标每单位 10 mil，PCB 坐标、线宽与直径为 mil，角度为度。无坐标字段的类别 `coordinate_unit` 为 null。图页线段不一定是导线，PCB 直线也不一定是铜走线。内嵌封装中的几何不计入这三类板级记录。检查连接或板层时请分别用 `file.connections`、`file.board` 复核。

图页 META 每侧另有 `profile_status`。与同 UUID 的 `profile.sheets` 项在标题、父图 UUID、正整数页序上吻合为 `consistent`，不一致或字段不完整为 `inconsistent`，索引项不存在为 `missing`，文档有冲突或存在多个有效 META 时为 `ambiguous`。此项只核对该图页，不能证明整组页序连续或推断谁执行了改名。只有索引或文件名变动时，分别查 `profile` 和 `documents`。

## 覆盖范围与省略

- `summary.records` 统计全部可比较的有效记录差异，其中 `summary.revisions` 为上述八类的数量，`summary.unprojected_records` 为其余记录数量。总计不受筛选影响。另查 `summary.conflicts`，冲突身份不按删除或新增计算。核对两侧的 `ignored_entries`，未识别项没有逐文件比较。
- `changed_fields` 列出上述类别选定字段中的变化，包含增减。`other_changed_fields` 是其余变化字段的数量。每侧 `omitted_fields` 标记原数据中存在但未展示的选定字段，`other_field_count` 是选定范围以外的字段数。数据主体不是对象时无法按字段核对，相应计数为 null。没有显示前后值不代表值未变化。
- 只展示合适类型的短标量。属性键值只展示 `NET`、`Value`、`Name`、`Designator`、制造商与供应商名称和料号、`Symbol`、`Device`、`Footprint`、`Add into BOM`、`Convert to PCB`。自定义属性的键和值、对象和数组均省略。超过 512 个 UTF-8 字节、含控制字符、斜杠、反斜杠或常见内联数据标记的字段文本也会省略。某些合法网名可能因此隐藏。图元 ID 被省略时 `record_id_omitted` 为 true。结果仍可能含图纸文字、相对文件名和器件信息，请在分享前审阅。

## 筛选、续查与完整性

用 `document_id`、`doc_type`、`record_type` 精确筛选。例如比较批量板级修订时设置 `doc_type: "PCB"`，再用 `record_type: "VIA"` 只看过孔。每页 `limit` 为 1 至 100，默认 20。`total` 仅统计筛选后的行。继续查询时保持两条路径和筛选不变，将 `next_offset` 填入 `offset`，同时传入下面两个可选字段。

| 参数 | 来源 |
| --- | --- |
| `expected_source_sha256` | 上一页的 `before.sha256`，或原工程写出回执的 `output_sha256` |
| `expected_other_sha256` | 上一页的 `after.sha256`，或对照工程写出回执的 `output_sha256` |

指纹均为 64 位小写十六进制，覆盖已识别文件的相对路径和内容，所有视图均支持。任一不符时返回 `stale_source`，请从头比较。两份目录分别读取，不提供同时锁定两份工程的保证。

省略 `view` 时仍使用 `records` 查有效数据摘要和变化字段名。`documents` 比较文档身份、标题、归属、删除状态与文件位置，`profile` 比较索引声明，`files` 逐相对路径比较已识别文件的字节，`conflicts` 查看两侧未解决的冲突。仅有清单和一份工程时，使用 [`file.verify`](file-manifest.md)。
