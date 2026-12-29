# V3 只读采集扩展

面向嘉立创 EDA 专业版 V3 桌面客户端的预览扩展。菜单触发一次采集，只向本机中控台提交当前图纸的器件和图元快照。扩展没有编辑、保存或执行外部指令的入口，也不会定时取数。使用官方 CLI 或文件工程时无需安装。

## 安装包与校验

使用 v0.1.14 时，在[对应发布页](https://github.com/onexs-xsi/exiaor-jlceda-mcp/releases/tag/v0.1.14)下载 `jlceda-mcp-reader_v0.2.0.eext` 和 `SHA256SUMS.txt`。扩展单独提供，便携 ZIP 和在线升级均不自动安装。用 PowerShell 核对下载文件的 SHA-256，与校验清单中唯一的同名条目逐位比对。不一致时停止导入。

```powershell
Get-FileHash -LiteralPath '.\jlceda-mcp-reader_v0.2.0.eext' -Algorithm SHA256
```

下载扩展后可直接跳到「手动采集」。本扩展仅做过模拟验证，请先确认目标 V3 客户端支持所需接口。

## 从源码构建

在仓库根目录使用 Python 3.9 或更高版本。打包只用标准库，输出位置为 `extension/out/jlceda-mcp-reader_v0.2.0.eext`。模拟测试需 Node.js 18 或更高版本。

```sh
python -B extension/build.py
node --test extension/reader.test.cjs
```

## 手动采集

1. 在 V3 的「高级 → 扩展管理器」导入 `.eext`，按需启用扩展与外部交互权限。打开目标工程的原理图页或 PCB。
2. 在本机中控台「设置 → 桌面连接」切换到只读插件模式，生成一次性配对码。请只使用你自己的中控台刚生成的配对码，勿交给 AI 或第三方。
3. 在目标图纸选择「JLCEDA MCP → 提交当前页只读快照」。粘贴配对码，核对显示的工程名、图纸名和标识后，再选择「读取并提交一次」。采集期间请勿编辑或切换图纸。
4. 回到中控台核对工程和图纸标识、接收时间与采集范围。选择「授权读取快照」后，同一 Windows 用户下的本机 MCP 客户端和终端可以读取这张图纸。扩展显示已发送时，请以中控台的接收和授权状态为准。
5. 需要对照其他图纸时，先在 V3 手动选好下一张图纸，再在中控台选择「追加图纸」。每次都要用新配对码重复上一步的提交和核对，选择「授权追加本张」。最多接收同工程的 8 张图纸，共 16 MiB。工程标识或名称不一致、图纸标识重复以及超出限制时拒绝追加。

「取消配对」或「拒绝本张」只放弃本次采集，已有授权继续有效。每次配对只用一次。回执不明时先核对中控台，扩展不会重发。重新采集同一张图纸或更换工程前，请先断开并清除全部快照。断开或关闭持有授权的中控台会终止共享，已交给其他客户端的结果无法收回。

## 采集范围

每次只读取当前一张图纸，不遍历工程。快照包含工程及图纸名称和标识、图纸类别、器件图元 ID 和可用的位号、名称、规格、封装、引脚或焊盘信息。额外图元只记录标识、类别、可用网络名和部分图层编号。不会提交几何坐标、完整工程、任意自定义属性或账号信息。

| 图纸 | 器件 | 额外图元 |
| --- | --- | --- |
| 原理图页 | 当前页元件符号与引脚号，不根据引脚名推断网络 | 导线 `wire`、网络标识 `netflag`、网络端口 `netport`、网络标签 `netlabel` |
| PCB | 器件及焊盘编号、已返回的焊盘网络名 | 直线 `line`、圆弧 `arc`、过孔 `via`、铺铜 `pour`。除过孔外可返回图层编号。直线和圆弧可能是图形 |

- 优先按 ID 分批读取。器件 ID 集合前后复核一致时记录 `stable`，未能复核时显示 `unverified`。这项检查无法证明同页属性一直未变。遇到标识漂移或切换图纸时停止提交。
- 未取得字段和空字符串分别保留。封装名称不可用但有 UUID 时，用 `uuid:` 前缀注明引用。缺失引脚编号时不提交该器件不完整的引脚列表。无法完整读取的图元类别列入 `unavailable`，避免将未知误认为零个。
- 每次最多 10,000 个器件、100,000 个引脚或焊盘、50,000 个额外图元，请求体上限 4 MiB。超限停止提交。标识上限为 256 个 UTF-8 字节，文本字段为 1,024 字节，超长可选字段不截断、不提交。

## 检索与评估

授权后，在中控台的「桌面工程」查看下列结果，也可用终端或 MCP 的 `eda_read`。初次读取请从 `plugin.overview` 取得 `snapshot_id` 和 `documents`，每张图纸的 `captured_at` 为中控台收到快照时的 Unix 秒数。

| 中控台 | 能力 ID | 读取内容与范围 |
| --- | --- | --- |
| 图纸概况 | `plugin.overview` | 图纸来源、器件与图元计数、字段覆盖率。按类别区分已采集、未取得和未采集 |
| 快照检索 | `plugin.search` | 必填 `query`，默认忽略大小写做子串匹配。设置 `exact=true` 匹配完整字段。完整位号或器件 ID 命中时展开可用引脚 |
| 完整性评估 | `plugin.assess` | 列出空位号、同图重复位号、空封装、网络标注空值和未取得的数据。重复位号可能来自多分部器件 |
| 器件汇总 | `plugin.bom` | 逐图按名称、规格和封装文本分组。按位号检索仍返回整组，最多展示 8 个位号。数量未扣除不装配项，不能直接用于采购 |
| 网络汇总 | `plugin.nets` | 逐图按实际返回的非空网络名分组，区分大小写。显示相关引脚或焊盘数、各类图元数量及最多 6 个端点示例。同名不能证明连通 |
| 跨图核对 | `plugin.compare` | 按位号核对所有已授权原理图与一张 PCB，多张 PCB 必须指定 `pcb_id`。默认只列需复核的记录，传 `include_matches=true` 可查看封装文本相同项 |

前五项都可传 `document_id` 限定单张图纸。快照检索的 `field` 可选 `all`、`id`、`designator`、`name`、`value`、`footprint`、`pin`、`net`、`kind` 或 `layer`。器件汇总、网络汇总、跨图核对均可用 `query` 筛选，依次匹配器件描述或位号、网络名、位号。

以下为 PowerShell 示例。最后一步适用于已授权同一块板的原理图和一张 PCB 的情况。

```powershell
$exe = '.\exiaor-jlceda-mcp.exe'
$set = '{}' | & $exe read plugin.overview --stdin | ConvertFrom-Json
$set.documents
@{snapshot_id=$set.snapshot_id;query='SDA';field='net';exact=$true} | ConvertTo-Json -Compress | & $exe read plugin.search --stdin
@{snapshot_id=$set.snapshot_id;query='R7'} | ConvertTo-Json -Compress | & $exe read plugin.bom --stdin
@{snapshot_id=$set.snapshot_id} | ConvertTo-Json -Compress | & $exe read plugin.compare --stdin
```

概况以外的列表都支持 `offset` 和 `limit`（默认 20，范围 1 至 100）。下一页沿用同一份 `snapshot_id`、查询词和筛选条件，将 `next_offset` 作为下次的 `offset`。授权追加后标识改变，旧分页失效，请重新读取概况。

各图纸可能采自不同时刻。跨图核对不确认板归属，位号比较忽略大小写和首尾空格，含问号或缺失的位号不参与配对。单侧出现、同侧重复、封装引用不可比较和封装文本不一致会分开显示。每侧最多示例 4 个来源。请复核原图，不能据此认定缺件、封装几何匹配、电气连通或生产检查通过。

## 模式与权限

同一 Windows 用户下，支持桌面连接设置的中控台、终端与 MCP 服务共用一个选择，切换操作只能从中控台发起。切换前请结束在途任务，有未核实的 CLI 写入时先核对原工程与操作记录。切回 CLI 需要重新确认目标和预览。选择会保留，插件接收服务和授权不会随重启自动恢复。独立文件工程的功能不受影响。

仅在生成配对码后监听本机随机端口，配对码五分钟有效。接收一份快照后停止监听。授权内容通过 Windows 当前登录会话的内存映射共享。请只在信任本机同一用户下各客户端时授权。不要将配对码粘贴到聊天或工具参数中。

## 接口与实测边界

扩展按[官方菜单与清单规范](https://prodocs.lceda.cn/cn/api/guide/extension-json.html)声明 V3 引擎范围。使用[输入对话框](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_dialog.showinputdialog.html)和[外部请求接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_clienturl.request.html)，只请求 `127.0.0.1` 上配对码指定的端口。先向 `/pair` 验证接收方，再向 `/snapshot` 发送一次快照。

清单中的引擎范围不代表所有小版本均已验证。当前仅做模拟验证。具体 V3 构建的菜单、输入对话框、外部交互权限、请求选项透传、响应地址和可读字段须以实机为准。扩展要求请求拒绝重定向并检查响应地址。必要接口缺失、地址无法核实或目标变化时停止，不改走 CLI。
