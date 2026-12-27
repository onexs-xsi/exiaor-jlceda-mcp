# 核对搬移后的目录工程

拿到一个已写出并验证的副本后，可以为它生成单独的 JSON 清单。在另一处目录用这份清单核对入口和每个已识别的文件。全程不需要打开桌面编辑器。

## 用合成工程走一遍

从仓库根目录用 Windows PowerShell 7 运行 [双页工程示例](../examples/eprj-roundtrip.ps1)。请在提示时提供本机程序路径，输出位置使用临时目录下的全新子目录。脚本保留生成物，便于逐项查看。

```powershell
$exe = Read-Host '程序的完整路径，无需引号'
$demo = Join-Path ([IO.Path]::GetTempPath()) ('双页交付-' + [guid]::NewGuid().ToString('N'))
.\examples\eprj-roundtrip.ps1 -Executable $exe -OutputDir $demo
```

脚本与程序放在同一目录时可省略 `-Executable`。默认每次写入前提示，明确同意全部合成写入后可用 `-ConfirmWrites`。中途取消会保留已完成的阶段，再次演示请选另一个新目录。

| 输出 | 如何核对 |
| --- | --- |
| `design`、`wired`、`renamed` | 双页三实例的原件、扩展页新增导线的副本、接口页改网名的副本。 |
| `parts.csv`、`connections.json` | 来自 `renamed` 的物料和连接证据，保留批量修订前的值。 |
| `batch` | [整批修改](file-batch.md)两页后生成的独立副本。脚本按[器件与引脚要求](file-requirements.md)核对，并另示范缺失料号的判定。 |
| `manifest.json` | 为 `batch` 生成的外部清单。脚本显示并使用写出回执的 `manifest_sha256`，同时独立重算文件摘要。 |
| `moved` | 复制到不同目录名后，原清单核对结果应为 `verified: true`。 |
| `tampered` | 另建的对照样本。复制时只把接口页 J2 的 `TEST-C` 改为等长的 `TEST-X`。预期 `verified: false`、`counts.changed: 1`，差异行指向 `sch/接口板/接口页.esch2`。 |

两个样本都从 `batch` 独立复制，不会在已核对的副本上覆盖文件。负例只有在工具检出指定差异时才符合预期。需要再次核对时，用下面的命令和刚才显示的原始清单摘要，可将 `tampered` 换为 `moved` 查看两者的差别。

```powershell
$hash = Read-Host '粘贴 file.manifest 写出回执中的 manifest_sha256'
@{
    path = Join-Path $demo 'tampered'
    manifest_path = Join-Path $demo 'manifest.json'
    manifest_sha256 = $hash
    view = 'differences'
} | ConvertTo-Json -Compress | & $exe read file.verify --stdin
```

## 生成并保存回执

通过 `eda_write` 将清单写入工程目录外的新文件。以下路径和指纹均为示意，请换成实际值。副本刚由 `file.batch_apply` 等操作生成时，建议把回执里的 `output_sha256` 传入 `expected_source_sha256`。也可使用 `file.inspect` 返回的 `project.sha256`。

```json
{
  "id": "file.manifest",
  "args": {
    "path": "<工程目录绝对路径>",
    "output": "<清单输出目录>/Revision-01.json",
    "expected_source_sha256": "<原副本工程指纹>"
  }
}
```

`readback_verified: true` 表示新清单已经从磁盘回读核对。请从可信渠道**独立保留 `manifest_sha256`**，它对应这份 JSON 文件的完整字节。`source_sha256` 则对应工程的已识别文件。不要将二者混用。

清单包含格式标识、工程指纹、未识别项数量以及各个已识别文件的相对路径、大小和 SHA-256。不写绝对目录或图纸内容。相对路径仍可能含有工程名和图页标题，分享前请检查。清单不是数字签名，若清单与它的摘要一起被替换，不能用来证明来源身份。

## 在新位置核对

完整搬移工程目录，保留目录内部的文件名与相对位置。可以更改外层目录名。清单放在工程目录外，保持文件字节不变，使用 `eda_read` 调用下例。

```json
{
  "id": "file.verify",
  "args": {
    "path": "<副本目录绝对路径>",
    "manifest_path": "<交付目录绝对路径>/Revision-01.json",
    "manifest_sha256": "<可信回执中的清单摘要>",
    "view": "differences",
    "limit": 20
  }
}
```

程序先校验清单摘要和格式，再独立枚举目标目录。清单内的相对路径只用来对照，不会被当作读取指令。目标须能按目录格式安全枚举，包含唯一的 `.eprj3` 入口和可读取的 UTF-8 源文件。缺少入口、非法编码、链接或超限等会导致核对失败。文件内容变化即使破坏了图纸语法，只要还可枚举和读取，就能列出相应的差异。

| 字段 | 如何解读 |
| --- | --- |
| `recognized_match` | 已识别文件的路径、大小、内容摘要与工程指纹全部一致。 |
| `coverage_complete` | 生成清单时与本次核对均没有被忽略的目录项。 |
| `verified` | 以上两项同时成立。仅限文件核对，不涵盖空目录、时间戳、权限、电气设计或编辑器保存状态。 |
| `expected_ignored_entries`、`actual_ignored_entries` | 两次各自忽略的项数。即使数量一样，也没有核对那些项的名称或内容。 |
| `counts` | 全部已识别文件的 `same`、`changed`、`missing`、`added` 数量。改名表现为缺少旧路径并增加新路径。 |

默认 `differences` 只返回已识别文件的差异。出现额外说明文件等未识别项时，可能没有差异行，但 `coverage_complete` 和 `verified` 均为 false。不要把这种情况误读为已有图纸被改动，也不要据此宣称所有文件都已验证。

用 `view: "files"` 查看完整列表。按 `next_offset` 续查时可将上次结果的 `actual_sha256` 传入 `expected_source_sha256`，防止已识别内容变化后拼接结果。清单上限为 10 MiB，工程仍遵循目录读取限制。
