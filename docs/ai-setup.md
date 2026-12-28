# 本机接入 MCP

已有桌面程序时，可在「客户端接入」中切换通用 JSON、Codex 和 VS Code。使用「复制配置片段」把当前程序的绝对路径填到可信客户端，或展开说明后选择「复制给 AI 的部署说明」。后者只提供客户端类型和公开步骤，不含本机路径、凭据或原配置。服务已配好却连不上时，展开「连不上服务？」并选「复制只读诊断命令」。命令采用当前客户端和服务配置键，保留本机使用。三项都只复制文本。也可查阅[官网部署说明](https://exiaor.onexs.xyz/ai-setup.md)。

在 Windows 上使用 PowerShell 7.2 或更新版本。完整便携 ZIP 解压后，进入同时含有 exe 与 `scripts` 的顶级目录，即可运行 [scripts/setup-mcp.ps1](../scripts/setup-mcp.ps1) 接入客户端或切换已有服务。源码用户从已核实的仓库根目录使用同一命令。只有源码仓库提供构建所需的源码与锁文件，便携包用户可跳过构建预检和构建步骤。客户端接入无需管理员权限或已启动的 EDA。先检查本地脚本，保留客户端原有的信任和工具授权。

需要取得新版本时，先按 [GitHub 更新](github-update.md) 或[离线暂存](offline-update.md)核对材料。从旧程序下载、暂存、复核的新目录中只有四个更新文件。切换时使用另行核实的便携包或源码仓库内的脚本。已配置过该服务的用户可直接进入下文「升级已有服务」，保留原服务名和旧程序。

运行 MCP、构建 CLI、配置通用 JSON 和 VS Code 均不需要 Python。新建 Codex 配置也可直接完成。检查或自动合并带有其他设置的 Codex 文件需要额外的本机 TOML 解析器。

**给 AI 的操作边界**　先让用户指定要使用的程序来源、客户端和配置路径。没有授权时只生成片段或预览。只在用户已授权的范围内执行程序、构建、联网取依赖、写入或还原配置。授权范围不明时先停在相应步骤。不要把已有配置、凭据、备份或完整本机路径贴进对话。

## 1. 选择程序

**已有可信的本地 exe**　直接指定准备长期使用的完整路径，不要从压缩包临时目录或随时会被覆盖的构建目录接入。路径可含中文和空格，在输入提示中可直接粘贴资源管理器复制的路径。脚本会去掉路径外层的一对双引号。先看本地摘要和配置片段。这一步不执行该程序，也不读取客户端配置。

```powershell
$setup = (Resolve-Path -LiteralPath '.\scripts\setup-mcp.ps1').Path
$exe = Read-Host '本地 exe 的绝对路径'
$candidate = pwsh -NoProfile -File $setup -Client Json -Executable $exe | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '生成片段失败' }
$candidate.sha256
$candidate.snippet
$sha = Read-Host '从可信来源独立核实的 64 位 SHA-256'
```

摘要只能对照字节。未知程序自行算出的哈希不能证明其可信性。没有可核实的二进制来源时，可以选择以下本地构建方式。

**先看本机构建条件**　核对脚本后，可在仓库根目录执行以下只读检查。只需要终端和 MCP 时，去掉 `-WithDesktop`。已有可信程序的用户可跳过此步。

```powershell
pwsh -NoProfile -File .\scripts\setup-mcp.ps1 -Preflight -WithDesktop
```

输出仅供本机判断。脚本检查 `Cargo.toml` 与 `Cargo.lock` 是否存在、PowerShell 主次版本、系统架构，以及本机 PATH 下是否可见 Git、Cargo、Rust 和同目录的 `cl.exe` 与 `link.exe`。跳过非本机路径与重解析点。不会启动这些候选程序、读取客户端配置或发送数据。请勿因为某项为 `false` 自动安装软件或更改 PATH。

- `cl_and_link:false` 表示当前 PATH 未找到这对程序。构建工具仍可能从别处定位 MSVC。即使为 `true`，也要另行核对 x64 工具链和 Windows SDK。
- 仅在选择中控台时检查 [WebView2 Evergreen 注册信息](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。`seen` 表示读到非零版本。未看到、读取受限和未请求分别为 `not_seen`、`unreadable` 和 `not_requested`。不据此判断界面一定能打开。
- 预检返回成功表示完成了查询。程序来源、提交、依赖缓存、实际编译与客户端连接需要分别核验。预检结果不随环境报告发送。

**从固定提交构建**　需要可信的本机 Git、Cargo、Rust 和 x64 MSVC 工具链。选一个已核对过的本地仓库，确保 HEAD 对应用户指定的完整提交。构建目录必须尚不存在，父目录已存在且仅由可信用户管理。不要把它放进待提交的源码目录。

```powershell
$setup = (Resolve-Path -LiteralPath '.\scripts\setup-mcp.ps1').Path
$revision = Read-Host '已核实的完整 Git 提交号（40 位）'
$dir = Read-Host '新建构建目录的绝对路径'
$build = pwsh -NoProfile -File $setup -Build -SourceCommit $revision -BuildDir $dir | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '请检查工具链、源码或本地依赖缓存' }
$build
$exe = $build.executable
$sha = $build.sha256
```

上例默认构建终端和 MCP。需要图形中控台时，在上面的 `-Build` 命令中加 `-WithDesktop`，例如把生成 `$build` 的一行替换为以下命令。两次构建要用不同的新目录。

```powershell
$build = pwsh -NoProfile -File $setup -Build -WithDesktop -SourceCommit $revision -BuildDir $dir | ConvertFrom-Json
```

脚本用 [Git archive](https://git-scm.com/docs/git-archive) 提取匹配的提交，不打包工作区改动。构建目标为 `x86_64-pc-windows-msvc`，使用 `--release --no-default-features`，选中中控台时追加 `--features desktop`。打开界面需要 Microsoft Edge WebView2 运行时。脚本不安装运行时，也不会打开中控台。MCP 启动参数仍为 `serve`。

经校验的提交号只在构建子进程中设置为 `EXIAOR_SOURCE_REVISION`。构建完成后核对 `Cargo.lock`，执行 `check`，在新目录保留源码、可执行文件与 `origin.json`。回执列出提交、锁文件摘要、构建目标、Cargo 模式、`desktop`、exe 摘要和自检结果。新构建必须能核对提交标记和中控台选项。

默认 [Cargo `--frozen`](https://doc.rust-lang.org/cargo/commands/cargo-build.html) 要求锁文件和本地缓存可用。获准联网后，可在上面的构建命令中追加 `-AllowCargoFetch`，改用 `--locked` 获取缺少的依赖，不更新锁文件。失败后保留原目录，重试请选择新目录。构建会运行源码和依赖提供的构建脚本，也会使用本地工具链与配置。离线参数不能替代隔离环境。

## 2. 预览并验证 stdio

按实际配置文件的格式选择 `-Client`。每次只添加一项，默认服务名为 `exiaor-jlceda-mcp`。`command` 是程序的绝对路径，`args` 是只含 `serve` 的数组。即使路径含空格，也不要在 `command` 的值中再嵌套引号、拼接参数或加上命令解释器。

| 客户端模式 | 配置文件 | 使用的服务集合 |
| --- | --- | --- |
| `Json` | 接受 [MCP 通用本地服务配置](https://modelcontextprotocol.io/docs/develop/connect-local-servers) 的 `.json` 文件，包括采用该格式的 `.mcp.json` | `mcpServers` |
| `VSCode` | [VS Code 管理的 mcp.json](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)，例如工作区 `.vscode/mcp.json` | `servers`，每项带 `"type":"stdio"` |
| `Codex` | [Codex 的 config.toml](https://developers.openai.com/codex/mcp/) | `[mcp_servers.exiaor-jlceda-mcp]` |

不能只看扩展名选择模式。VS Code 工作区请用 `-Client VSCode` 指向 `.vscode\mcp.json`。通用 JSON 的 `mcpServers` 配置放在该文件中不会被按 VS Code 服务加载。

在第一步使用的同一个 PowerShell 窗口中继续。关闭会自动写回配置的客户端。目标必须是本地盘的绝对路径，父目录须已存在。脚本拒绝链接、重解析点、设备路径、路径变量和网络盘。配置限 UTF-8，合并前后各不超过 4 MiB。

```powershell
$client = Read-Host 'Json、VSCode 或 Codex'
$config = Read-Host '客户端配置文件的绝对路径'
$options = @('-Client', $client, '-Executable', $exe, '-Sha256', $sha, '-ConfigPath', $config)
# 仅在用户明确要求以另一个名称接入时，取消下一行注释并确认名称。
# $options += @('-ServiceName', 'eda-review')
# 仅在自动合并已含设置的 Codex 配置时，取消下一行注释。
# $options += @('-Python', (Read-Host '可信 Python 3.11+ 的 python.exe 绝对路径'))
$preview = pwsh -NoProfile -File $setup @options | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$preview.check.shutdown) { throw '未通过预览和自检' }
$preview
```

省略 `-ConfigPath` 仅生成片段。省略 `-Sha256` 不运行服务程序。提供摘要时，脚本先比对程序字节，再执行 `--version` 和 `check`，核对程序名称与两次应答中的版本。`check` 启动同一 exe 的 `serve` 子进程，检查 MCP 初始化、ping、四个工具入口、`eda_read` 读取 `server.info` 以及正常退出。此步骤不连接 EDA，无法证明程序来源或客户端已加载新配置。旧程序若缺少自检或入口，先换成已核实的版本。较新的能力仍需在客户端用 `eda_find` 查询，同一版本号也可能对应不同提交和字节。

全新、空白或仅有整行注释的 Codex 配置可直接使用。用同一服务名和程序路径再次预览时，如果配置仅含中控台复制或脚本生成的原样片段（可有空白和整行注释前缀），无需 Python 即可识别为 `unchanged`。支持 LF、CRLF 及可选的末行换行，原始字节保持不变。有其他设置或片段已改动时，请明确指定可信的 [Python 3.11+](https://docs.python.org/3/library/tomllib.html)。脚本通过标准输入把文本交给本机标准库 `tomllib` 校验，不安装 Python 包。没有解释器时可只生成配置片段供人工核对，保留已有配置。手工编辑不生成脚本还原回执。

```powershell
$result = pwsh -NoProfile -File $setup -Client Codex -Executable $exe -Sha256 $sha | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '未通过自检' }
$result.snippet
```

普通 JSON 严格解析，VS Code 模式允许注释与末尾逗号。重复键、同名异配、不能安全追加的 TOML 表都会中止。同名配置完全相同时，`change` 为 `unchanged`，无需写入。

### 不同程序并列接入

若要保留原服务并单独核对另一个位置的程序，请先独立核实新程序的来源和摘要，再在上面的预览命令中启用 `-ServiceName eda-review`。例如已有默认服务时，新项在通用 JSON 中为 `mcpServers` 下的 `eda-review`，在 VS Code 中为 `servers` 下的 `eda-review`，在 Codex 中为 `[mcp_servers.eda-review]`。检查预览中的 `service`、`executable` 和 `check`，使用同一组参数和预览标识执行第 3 步。

服务名限 1 至 32 个 ASCII 字母、数字、下划线或连字符，首字符须为字母或数字。脚本保留大小写，拒绝与已有名称仅大小写不同的键，以及 `__proto__`、`constructor`、`prototype`、`toString` 等对象原型保留名。此选项仅用于接入，不改变程序身份、工具名称、构建或还原方式。写入自定义名称必须携带该名称对应的 `-ExpectedPlan`。

服务并列不会自动切换客户端当前使用的程序。加载后请指定服务，分别读取 `server.info` 对照各自的版本和提交标记。**同一项任务只交给其中一个服务执行**，不要向两项重复派发。若客户端无法区分同名工具，请先在客户端停用另一项。

### 已经用其他名称接入

预览时查看 `alias_count` 和 `alias_warning`。脚本只在指定配置的服务集合中对照本地程序路径和唯一参数 `serve`，忽略 Windows 路径的大小写及斜杠方向。只返回数量和提示，不显示别名、环境变量或其他服务配置。没有指定配置文件时，`alias_count` 为 `null`。脚本不会展开变量、查找其他客户端的配置或执行这些别名。数量为零也不能排除使用了包装器或其他路径的服务。

发现其他名称已使用同一程序时，优先沿用原服务，停在预览即可。已有别名需要更换程序时，可用第 4 节的升级流程明确指明该名称。即使不同别名各有独立的环境设置，也会给出提示。只有用户明确要求再增加一项时，才在原窗口执行下面这段重新预览。请重新核对返回的配置及标识。

```powershell
if ($preview.alias_count -lt 1 -or $preview.change -ne 'merge') { throw '没有待确认的额外服务' }
$options += '-AllowAdditionalService'
$preview = pwsh -NoProfile -File $setup @options | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$preview.check.shutdown -or !$preview.allow_additional_service) { throw '请重新检查预览' }
$preview
```

使用 `-AllowAdditionalService` 时，写入必须保留此开关并携带**重新预览**得到的 `-ExpectedPlan`。原计划不能授权增加第二个服务。程序和参数相同也不会复制别名的环境或权限设置。

### 已有服务连不上时先只读检查

用户明确指定配置文件后，可单独运行 `-CheckConfig`。这里只需上面的脚本位置、预期程序绝对路径、客户端类型和配置路径，可以跳过部署预览。脚本只检查指定文件里的目标服务和预期程序是否存在，不搜索其他位置、不执行配置中的命令、不改配置。自定义名称须按原大小写传入。Codex 文件仅有空白、整行注释或中控台、脚本生成的原样目标片段时可省去 Python。

中控台会按当前选择生成一段独立命令。在含有 `scripts/setup-mcp.ps1` 的便携包顶级目录或经核实的仓库根目录，用 PowerShell 7.2+ 运行，按提示在本机提供预期程序和目标文件的完整路径。即使是 AI 帮助完成的接入，也请先核对实际使用的服务配置键和生效范围。中控台不会扫描现有设置或自动运行脚本。

```powershell
$review = @('-CheckConfig', '-Client', $client, '-Executable', $exe, '-ConfigPath', $config)
# $review += @('-ServiceName', 'eda-review')
if ($client -eq 'Codex') {
    $python = Read-Host '可信 Python 3.11+ 的 python.exe 绝对路径（可选）'
    if ($python) { $review += @('-Python', $python) }
}
$answer = pwsh -NoProfile -File $setup @review
$rc = $LASTEXITCODE
if ($rc -notin 0,3) { throw '请核对参数、文件格式、读取权限和 TOML 解析条件' }
$answer | ConvertFrom-Json
```

退出码 `0` 表示 `match`，检查的静态项一致。退出码 `3` 表示 `attention`，按 `issues` 核对。无法完成解析或输入不合要求时退出码为 `1`。诊断 JSON 只给出客户端类型、状态、问题代码及受限的本服务工具名，省略路径、服务别名、配置值和凭据。

| 提示 | 在本机核对 |
| --- | --- |
| `config_missing`、`executable_missing` | 指定文件或预期 exe 缺失。移动程序后核对新位置。 |
| `wrong_group`、`missing_group`、`invalid_group` | 对照上表确认客户端和服务集合。 |
| `missing_service`、`name_conflict`、`invalid_service` | 确认服务名、大小写和服务项结构。 |
| `command_mismatch`、`args_mismatch`、`transport_mismatch` | 核对绝对路径、唯一参数 `serve` 和 stdio。路径忽略大小写与斜杠方向，变量和包装命令不会展开。 |
| `disabled_setting`、`invalid_switch` | Codex 检查 `enabled`。JSON 与 VS Code 识别服务项的 `enabled` 和 `disabled` 提示，实际支持以客户端为准。 |
| `allowlist_restricted`、`denylist_restricted`、`invalid_tool_policy` | Codex 的 `enabled_tools` 或 `disabled_tools` 限制入口或格式不正确。`blocked_tools` 仅列出经这两项判断受限的四个入口中的名称。 |

即使匹配，`runtime_verified` 和 `permissions_verified` 仍为 `false`。还需分别确认程序来源和自检结果、客户端加载的配置范围、运行权限与工具授权。保留用户有意设置的限制。

## 3. 明确授权后合并

核对 `config_path`、`service`、`snippet`、程序摘要、`check`、`before_sha256` 和 `after_sha256`。首次创建时 `before_sha256` 为 `absent`。`-ExpectedConfig` 只核对修改前的内容。请同时传入本次预览的 `plan_id`，把客户端类型、服务名、两条路径、程序摘要和配置前后摘要一起锁定，避免不同目标混用。更换脚本版本或参数后请重新预览。这个标识只作比对，不能替代用户授权。只在用户确认 `create` 或 `merge` 的目标和内容后执行。

```powershell
$receipt = pwsh -NoProfile -File $setup @options -ExpectedConfig $preview.before_sha256 -ExpectedPlan $preview.plan_id -Apply | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '请先核对配置和备份，不要直接重试' }
$receipt
```

写入前会重新校验程序、stdio 和配置摘要。脚本在同一父目录内创建仅授予当前用户访问权限的 `.mcp-setup-…` 备份目录。通过不覆盖的移动新建文件，或用 [File.Replace](https://learn.microsoft.com/en-us/dotnet/api/system.io.file.replace) 替换已有文件并保留原件。随后重新读取目标和备份核对摘要。不要在操作期间并发编辑或同步配置。替换后发现不符会中止并保留现场，不自动重放。

**保存回执并保护备份。** `backup` 指向的目录可能含有其他服务的完整密钥。不要将其加入版本控制、同步、上传或提交给 AI。若工作区无法满足此条件，使用独立的客户端配置目录或仅生成片段。写入成功后重新加载客户端，由用户完成信任与工具权限确认。通过客户端调用 `eda_read`，参数为 `{"id":"server.info","args":{}}`，确认实际连接的版本。`eda_write` 会出现在服务清单中，不要为此开启自动批准。

对照 `$preview.check` 与客户端 `server.info` 中的 `version`、`revision`、`desktop`。同一版本可来自不同提交，同一提交也能构建两种程序。`revision` 应为可信提交的前 12 位小写十六进制字符。`desktop=true` 表示编入了 Windows 中控台，不证明 WebView2 可用或 EDA 已连接。标记不符时请核对配置路径并重新加载正确的服务。旧程序缺失的 `revision` 在脚本里显示为 `unknown`，缺失的 `desktop` 显示为 `null`，这些情况均无法确认对应信息。构建标记不能替代独立的程序摘要和来源核验。

写入或还原在替换阶段失败时，请先停止操作。若错误信息包含 `backup_name`，请在配置文件的同级目录找到这个文件夹，保留原件、暂存文件和本机回执。该字段只给出目录名，不能说明替换是否生效。

## 4. 升级已有服务

适用于某个现有服务已按精确名称配置、`command` 指向指定旧 exe、参数为 `["serve"]` 的情形。切换只改这一项的 `command`，保留服务名、参数、环境设置、工具策略和其他服务。通用 `Json` 要求严格 JSON；只有 `VSCode` 模式支持 JSONC 注释与末尾逗号。`Codex` 要求可安全定位的单行 `command` 字段。含其他设置的复杂 Codex 文件请额外提供受信任的 Python 3.11+。

先关闭会自动写回该配置的客户端，保留旧 exe 和[更新前备份](offline-update.md#更新前备份)。分别从可信构建记录或已核实的发布材料取得**旧 exe 和新 exe 各自的 SHA-256**。`update.json` 的摘要用于更新包核对，此处两个摘要都对应可执行文件。下面的脚本预览与应用操作会再次核对字节，并运行两份程序的 `--version`。只有新程序会运行 `check` 核实 stdio 握手与四个入口。执行前应先取得运行两份程序的授权。下载和离线暂存阶段不会运行候选。

```powershell
$ErrorActionPreference = 'Stop'
$setup = (Resolve-Path -LiteralPath '.\scripts\setup-mcp.ps1').Path
$client = Read-Host 'Json、VSCode 或 Codex'
$config = Read-Host '该客户端已有配置的绝对路径'
$oldExe = Read-Host '该服务当前使用的旧 exe 绝对路径'
$oldHash = (Read-Host '已独立核实的旧 exe SHA-256').Trim().ToLowerInvariant()
$newExe = Read-Host '已核实且准备长期保留的新 exe 绝对路径'
$newHash = (Read-Host '已独立核实的新 exe SHA-256').Trim().ToLowerInvariant()
$switchArgs = @('-Client', $client, '-ConfigPath', $config, '-Executable', $newExe,
    '-Sha256', $newHash, '-UpgradeFrom', $oldExe, '-FromSha256', $oldHash)
# 服务使用非默认别名时，指定它在原配置中的准确名称。
# $switchArgs += @('-ServiceName', 'eda-review')
# 已有复杂 Codex 配置时，指定可信的本机解释器。
# $switchArgs += @('-Python', (Read-Host '可信 Python 3.11+ 的 python.exe 绝对路径'))
$json = pwsh -NoLogo -NoProfile -NonInteractive -File $setup @switchArgs
if ($LASTEXITCODE -ne 0) { throw '切换预览失败，请核对原服务、文件格式与两份程序' }
$switch = $json | ConvertFrom-Json
if ($switch.operation -cne 'upgrade' -or $switch.change -cne 'switch' -or $switch.applied -ne $false -or
    $switch.previous_sha256 -cne $oldHash -or $switch.sha256 -cne $newHash -or $switch.plan_id -cnotmatch '^[a-f0-9]{64}$') {
    throw '未取得与原程序一致的切换预览'
}
$switch | Select-Object service,config_path,previous_executable,executable,previous_sha256,sha256,before_sha256,after_sha256,plan_id
[pscustomobject]@{ OldVersion = $switch.previous_check.version; NewVersion = $switch.check.version }
```

核对客户端与服务名、两条程序路径、两个自报版本和两个程序摘要。升级要求新程序自报版本高于旧版本。配置的 `before_sha256`、`after_sha256` 分别对应原文件和预期新文件。确认此次升级后，在同一窗口用**完全相同的参数**提交原配置摘要和计划号。

```powershell
$json = pwsh -NoLogo -NoProfile -NonInteractive -File $setup @switchArgs -ExpectedConfig $switch.before_sha256 -ExpectedPlan $switch.plan_id -Apply
if ($LASTEXITCODE -ne 0) { throw '切换未获确认，请检查当前配置和备份' }
$receipt = $json | ConvertFrom-Json
if ($receipt.applied -ne $true -or !$receipt.restore_token) { throw '请保留现场并核对本机回执' }
$receipt | Select-Object operation,applied,config_path,before_sha256,after_sha256,backup
```

将完整回执（含 `restore_token`）留在受保护的本地位置。旧程序缺失、程序摘要或原配置变化时应重新核对，勿重复应用旧计划。配置切换成功后，由用户重启或重载该客户端，在原服务内读取 `server.info`，比对新版本与构建标记；脚本不重启客户端，不提升权限。需要回到旧程序时使用本次回执还原，不将旧版本作为新的升级目标。

## 5. 按同一份回执还原

关闭客户端，在同一路径先核对还原预览。若先前是新增文件，还原将其移至备份目录。若先前是合并，还原会恢复合并前的字节并归档当前文件。配置或备份已改变时拒绝还原，以免丢失后续修改。

```powershell
$undo = @('-ConfigPath', $receipt.config_path, '-Restore', $receipt.restore_token)
pwsh -NoLogo -NoProfile -NonInteractive -File $setup @undo
if ($LASTEXITCODE -ne 0) { throw '请人工核对目标和备份' }
```

本地回执不在当前会话时，可从原备份目录的 `undo.txt` 读取还原标识，并指定原配置路径。仅在用户确认预览后执行还原。

```powershell
pwsh -NoLogo -NoProfile -NonInteractive -File $setup @undo -Apply
if ($LASTEXITCODE -ne 0) { throw '还原未完成，请核对旧程序、配置和原备份' }
```

对于升级回执，还原目标是升级前同一份配置和原程序路径。旧程序丢失或其摘要与升级记录不符、配置或备份发生变化时，请停止还原并核对本机记录。还原成功后重载客户端，在原服务运行 `server.info`，比对旧版本和提交，再继续工作。需要手工回退时，可用升级前的本地备份比对该服务，将 `command` 指回已核实的原路径；保留其他服务在此期间的变更。
