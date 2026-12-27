# 将多页修订写入同一份目录工程副本

用 `file.batch_preview` 对同一个本机 `.eprj3` 目录工程安排 1 至 32 项修订。预览只读，按原工程定位全部目标，再在内存中解析合并后的结果。核对后用 `file.batch_apply` 一次写到新的目录。两步都不启动编辑器。

## 从原件取值

用 `eda_read` 调用 `file.inspect`，从 `project.sha256` 取得整份工程的指纹。再用 `file.records` 查目标图页的 TEXT、ATTR 或 META，记录精确的外层 `header.id`、当前值和归属。查导线时用 `file.connections` 的 `segments` 视图，核对 `wire_id`、`wire_segment_count` 和直接属性 `direct_net`。组名可能来自相邻导线。

下例在两个图页修改文字和器件属性，新增一段导线，改名并交换两页的次序。把示例路径、标识、旧值、坐标和网名换为实际数据。建议同时在 `args` 中传入 `expected_source_sha256`，要求预览和执行都基于刚才读取的工程。

```json
{
  "id":"file.batch_preview",
  "args":{
    "path":"<原工程绝对路径>",
    "output_dir":"<新副本的绝对路径>",
    "changes":[
      {"kind":"edit","document_id":"page-a","record_type":"TEXT","record_id":"label","old_value":"电源","new_value":"输入电源"},
      {"kind":"edit","document_id":"page-b","record_type":"ATTR","record_id":"value-1","attribute_key":"Value","old_value":"10k","new_value":"22k"},
      {"kind":"wiring","document_id":"page-a","change":{"kind":"add_wire","start":[10,20],"end":[30,20],"net":"SIG"}},
      {"kind":"rename_page","document_id":"page-a","old_title":"电源","new_title":"电源输入"},
      {"kind":"rename_page","document_id":"page-b","old_title":"接口","new_title":"扩展接口"},
      {"kind":"reorder_pages","schematic_id":"sch","old_order":["page-a","page-b"],"new_order":["page-b","page-a"]}
    ]
  }
}
```

所有旧值都指向原件。相同图元 ID 在不同图页分别定位。一个图页内不能重复修改同一目标，也不能把前一项新生成的 ID 或新值用作后续选择条件。

- `edit` 只替换字符串。ATTR 填属性自身 ID 和精确键名，须属于唯一可核实的未锁定器件。不能借此修改 Device、Symbol、Footprint 或 NET。位号不能占用原件中其他同页器件的位号，合并后也要满足此条件。
- `wiring` 的 `change` 与 `file.wiring_preview` 一致。坐标是 10 mil 单位的整数，Y 轴向上。改名用 `{"kind":"rename_wire","wire_id":"w1","old_net":"SIG","new_net":"SIG_IN"}`，删除用 `{"kind":"remove_wire","wire_id":"w1","old_net":"SIG"}`。支持可确认的单直线、直接 NET 属性及精确端点组。冲突网名、无法核实的接触、锁定或未解除的依赖会阻止相应操作。
- `rename_page` 使用完整图页 UUID、原始标题和新标题。每个图页最多改名一次，可以与同页文字、属性、导线和页序修订合用。
- `reorder_pages` 每批最多一次。列出同一父原理图全部 2 至 64 个图页的 UUID。旧次序必须和 `profile.sheets`、有效 META 的 `zIndex` 完全相同，从 1 开始连续编号。父图、标题和归属也须一致。仅重排时，标题和文件名不变。

## 图页改名的核对范围

用 `file.inspect` 的 `documents`、`profile` 视图和 `file.records` 的 `record_type: "META"` 对照原件。每个涉及改名的父原理图须有 1 至 64 个图页，索引和有效记录中的整组 UUID、父图、标题与页序须一致。目标页应独占 `sch/<父图名>/<旧标题>.esch2`，同一目录下有父图的 `.ecfg` 文件。图页可以包含内嵌库文档，它们会随文件一起复制。跨文件拆分的文档不支持随页移动。

改名保留图页 UUID 和历史，更新副本的 `profile.sheets` 标题、图页 META 和文件名。若同时调序，该页仅追加一条 META 修订，同时记录新标题和页序。请在预览的 `changes` 中核对 `schematic_id`、`old_title`、`new_title`、`old_file`、`new_file`。同批文字和导线修订中的 `revision.file` 仍指向原件。副本里请按 UUID 和新路径查找。改名不会搜索替换图面文字、网名、图框或外部文件中的路径。

标题须采用 Unicode NFC，首尾无空白，最多 249 个 UTF-16 代码单元。程序另加 `.esch2` 后缀。拒绝 Windows 保留设备名、路径分隔符、结尾句点等不安全名称。比较原有标题、新标题和文件路径时也会检查 NFKC 规范化及大小写冲突。不能只改大小写，不能直接交换两个标题或复用同批腾出的旧名。

若原名与实际文件不一致、目标页的索引项、DOCHEAD 或有效 META 带有无法解释的扩展字段，或图页 `source`、工程 `config.defaultSheet` 非空，改名会拒绝整批请求。先核对 `invalid_page_title`、`unsupported_page_rename` 或 `ambiguous_page_order` 对应的名称、文件结构与页序，不要手改原件来绕过检查。

## 核对后写出

核对 `changes`、`source_sha256` 和 `expected_output_sha256`。有导线变更时，`connections` 对每个涉及导线的图页各列一次整批修订前后的差异。位号、端点接触、网络或同组导线成员变化都可能计入 `changed_pin_count`。每页最多展示 20 个引脚样本，`truncated` 标明是否还有其他变化。只核对文件中支持的几何和记录，不证明电气连通、设计规则或编辑器原生保存状态。

将同次预览返回的 `request` 和 `plan_id` 原样作为 `eda_write` 调用 `file.batch_apply` 的两个参数。计划有效期十分钟，绑定原始请求、路径、原件指纹和预期结果。更改任一项都应重新预览。

输出必须是原工程外尚不存在的新目录，父目录须已存在。源目录包含未识别文件、冲突或不明确的图页范围时拒绝生成。执行先独占创建新目录，逐文件写入，最后写入口文件。写后逐字节重读、重新解析，核对目标、引脚差异和原件指纹。成功时 `verified` 为 true，`output_sha256` 与预期一致。

写出并非一次性文件系统事务。中断或 `output_unverified` 可能留下部分文件，程序不会删除、覆盖、回滚或重试。请保留现场，先用 `file.inspect`、`file.diff` 核对已有结果；入口尚未生成时需先检查目录内容。不要把残留目录当作已验证副本。
