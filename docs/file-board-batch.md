# 一次修订多个 PCB 图元，保留原工程

用 `eda_read` 调用 `file.board_batch_preview`，可在同一份本机 `.eprj3` 目录工程中安排 1 至 32 项改动，跨 PCB 也可以。预览只在内存中合并并检查。核对后用 `eda_write` 调用 `file.board_batch_apply`，将整份工程写到一个新目录。两步均不启动 EDA。

## 从原件核对目标

1. 用 `file.board` 的 `boards` 视图找到 PCB 文档的 `document_id`。不要填逻辑板、封装或板名。
2. 在同一文档的 `tracks`、`vias` 视图查找目标，把行内的字符串 `id` 填入 `record_id`。对照 `net`、线段端点与 `width`，或过孔中心与 `diameter`、`hole_diameter`。所有长度均用 **mil**，画布显示毫米时也一样。
3. 查丝印用 `file.records`，指定 `document_id` 和 `record_type:"STRING"`，取有效记录的 `header.id`、`data.layerId`、`data.text`。核对各次读取的 `project.sha256` 相同，建议将这 64 位小写十六进制值作为预览的 `args.expected_source_sha256`。指定后，预览和执行都检查整份工程。

下面是线宽、过孔和丝印一起修订的预览示例。请将路径、标识、网名和新旧值换成实际内容。

```json
{
  "id":"file.board_batch_preview",
  "args":{
    "path":"<原工程目录或入口文件绝对路径>",
    "output_dir":"<新副本目录绝对路径>",
    "changes":[
      {"document_id":"b","record_id":"track","change":{
        "kind":"line_width","layer_id":1,"net":"SIG","old_width_mil":6,"new_width_mil":8.25
      }},
      {"document_id":"b","record_id":"v","change":{
        "kind":"via_size","net":"SIG","old_diameter_mil":20,"old_hole_mil":10,
        "new_diameter_mil":24,"new_hole_mil":10
      }},
      {"document_id":"b","record_id":"mark","change":{
        "kind":"silk_text","layer_id":3,"old_text":"REV A","new_text":"REV B"
      }}
    ]
  }
}
```

每个 `change` 和 `file.board_preview` 的单项参数相同。所有旧值都和同一份原件比较。不同 PCB 可有同名图元，同一 PCB 的同一目标只能列一次。图元 ID 限 1 至 16 个小写英文字母或数字，保持字符串类型。文档 ID 精确匹配，首尾空白或仅靠英文字母大小写区分同名目标的请求会被拒绝。

- `line_width` 仅改有明确网名的独立直线 `LINE`。支持顶层 1、底层 2，以及声明为 `SIGNAL` 的 15 至 46 层。
- `via_size` 仅改有明确网名的独立 `NORMAL` 过孔。直径和孔径都要填，直径必须大于孔径，至少改变一项。两面铜层和所有启用的内铜层都须可核实且未锁定。
- `silk_text` 仅改内置字体的独立单行文字，顶层丝印为 3，底层为 4。网名和文字都不能为空白、包含控制字符或超过 512 个 UTF-8 字节。

工程包含未识别文件或日志冲突、目标 PCB 跨多个源文件、图元锁定、归属不清、层声明不符、原值不符或没有实际变化，都会阻止整批预览。不会跳过失败项继续生成部分计划。

## 核对后写出

按请求顺序查看 `changes` 中每个目标的文档、图元、位置、原值 `before` 和新值 `after`。前后值只列实际变更的字段。检查 `source_sha256`、`expected_output_sha256` 和输出目录。将同次预览返回的 `request` 对象和 `plan_id` 原样作为 `file.board_batch_apply` 的两个参数，十分钟内有效。变更请求、次序、来源或目标路径后须重新预览。

输出目录须在原工程之外、尚不存在，且父目录已存在。程序在副本中追加修订并保留历史，最后写入口文件，再从磁盘核对所有文件的内容、每个目标的有效记录及原件指纹。成功时 `verified` 为 true，`output_sha256` 与预览的 `expected_output_sha256` 一致。这里只验证文件，未重铺铜、重新布线、渲染文字或检查电气连接、间距和制造规则。

目录写入中断或返回 `output_unverified` 时，可能已有部分文件。程序不删除残留、不覆盖、不自动重试。先查看新目录，入口完整时可用 `file.inspect`、`file.diff` 复核。核对前请勿把它当作已验证副本。
