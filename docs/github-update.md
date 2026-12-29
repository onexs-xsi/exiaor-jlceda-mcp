# 从 GitHub 获取 Windows x64 便携包或更新

首次使用可手动下载便携 ZIP，它包含程序、许可、中文帮助、客户端接入脚本和[可选的本机连接扩展](../extension/README.md)。已有支持在线更新的 Windows x64 MSVC 桌面版时，可用**原先可信的程序**把更新所需的四个文件下载到新目录，核验后自行决定何时切换。两个流程都保留旧程序。产品按预览版提供，是否已有可下载资产以[本项目发布页](https://github.com/onexs-xsi/exiaor-jlceda-mcp/releases)为准。

**使用只读插件的用户**　主程序在线更新不会替换 EDA 中的扩展。升级到实时连接时，请从同一发布页下载 `.eext`，或使用便携 ZIP 的 `extension/` 目录中的同名文件，在 EDA 扩展管理器重新导入后配对。使用官方 CLI 或文件工程时无需安装插件。

## 首次使用或需要完整帮助时下载 ZIP

1. 在发布页核对仓库为 `onexs-xsi/exiaor-jlceda-mcp`，选择明确的数字版本标签。把该版本的 `exiaor-jlceda-mcp-<版本>-windows-x64.zip` 和 `SHA256SUMS.txt` 下载到同一个目录。GitHub 自动生成的源码压缩包只含源码。
2. 下面用 `0.1.16` 示范命名。请换成实际选定的版本。在 PowerShell 7 执行以下命令，先匹配清单中的**唯一同名条目**并核对 ZIP 全文件 SHA-256。

```powershell
$ErrorActionPreference = 'Stop'
$version = '0.1.16'
$base = "exiaor-jlceda-mcp-$version-windows-x64"
$downloads = Get-Item -LiteralPath (Read-Host '两个下载文件所在的本机目录')
$zip = Join-Path $downloads.FullName "$base.zip"
$sums = Join-Path $downloads.FullName 'SHA256SUMS.txt'
$pattern = '^([0-9a-f]{64})  ' + [regex]::Escape("$base.zip") + '$'
$hit = @(Select-String -LiteralPath $sums -Pattern $pattern -CaseSensitive)
if ($hit.Count -ne 1) { throw '校验和文件未唯一列出所选 ZIP，请重新核对版本和来源' }
$expectedZip = $hit[0].Matches[0].Groups[1].Value
$actualZip = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualZip -cne $expectedZip) { throw 'ZIP 摘要不符，停止解压' }
$actualZip
```

`SHA256SUMS.txt` 与 ZIP 同处一个 Release 时可以检出下载损坏或选错版本。该文件没有独立的发布者签名。需要独立证明来源时，应在解压前将显示的摘要与通过另一条可信渠道取得的 ZIP 摘要比对。

3. 在本机磁盘选择一个**全新**的安装目录，保留 ZIP 的目录层次。以下操作只创建目录并解压。更新已有部署时，请先保留旧目录、记录实际客户端所用的程序路径，并按[更新前备份](offline-update.md#更新前备份)保留本机配置。

```powershell
$dest = Read-Host '用于此次解压的新本机目录绝对路径'
if ($dest -notmatch '^[A-Za-z]:[\\/]' -or (Test-Path -LiteralPath $dest)) { throw '请指定尚不存在的本机目录' }
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($dest))
if ($drive.DriveType.ToString() -notin @('Fixed','Removable','Ram')) { throw '请选择可核实的本机磁盘' }
$parent = Get-Item -LiteralPath (Split-Path -LiteralPath $dest)
if (-not $parent.PSIsContainer) { throw '请先选择已存在的父目录' }
$null = New-Item -ItemType Directory -Path $dest -ErrorAction Stop
Expand-Archive -LiteralPath $zip -DestinationPath $dest -ErrorAction Stop
$portable = Join-Path $dest $base
$newExe = Get-Item -LiteralPath (Join-Path $portable 'exiaor-jlceda-mcp.exe')
$newExe.FullName
```

准备启用时打开包内 `QUICKSTART.zh-CN.md`，按[快速上手](../QUICKSTART.zh-CN.md)运行自检。单独决定是否接入客户端。完整便携目录含帮助文件，不能直接作为 `update verify` 的四文件暂存目录。

## 已有可信程序时在线核对

在同一个 PowerShell 7 窗口使用客户端实际指向的旧程序。先读本机身份，再执行一次明确的联网检查。旧程序缺少 `update check` 时，可直接使用上面的手动 ZIP 流程。

```powershell
$ErrorActionPreference = 'Stop'
$currentExe = (Get-Item -LiteralPath (Read-Host '当前可信 exe 的完整路径')).FullName
$localJson = & $currentExe update status
if ($LASTEXITCODE -ne 0) { throw '无法核对当前程序' }
$local = $localJson | ConvertFrom-Json
if ($local.name -cne 'exiaor-jlceda-mcp' -or $local.desktop -ne $true -or $local.target -cne 'x86_64-pc-windows-msvc') {
    throw '此在线流程需要 Windows x64 MSVC 桌面版'
}
$local | Select-Object name,version,revision,target,desktop,sha256
$checkJson = & $currentExe update check
if ($LASTEXITCODE -ne 0) { throw '未取得可核验发布，请看终端错误码' }
$check = $checkJson | ConvertFrom-Json
$check | Select-Object state,tag,release_url,manifest_sha256
$check.candidate | Select-Object version,revision,target,desktop,program
```

| `state` | 如何处理 |
| --- | --- |
| `newer` | 有更高的兼容数字版本。核对版本、提交与清单摘要后可预览下载。 |
| `same_build` | 版本和程序 SHA-256 均相同，继续使用现有程序。 |
| `same_version` | 数字版本相同但程序摘要不同。保留本机程序，向维护者核实构建。 |
| `local_newer` | 本机数字版本更高，保留现有程序。 |

### 先预览，再下载

从已信任的发布记录核对 **`update.json` 本身**的 SHA-256。手动下载的 `SHA256SUMS.txt` 中对应 `update.json` 的那一行也可用于比对。同一 GitHub 发布页提供的多份摘要依赖同一个来源。这个摘要与 ZIP 摘要、exe 摘要各自对应不同文件。使用已存在的本机父目录，在其中选择新的、尚未使用的目标目录。

```powershell
if ($check.state -cne 'newer') { throw '只有更高的兼容版本可下载到新目录' }
$hash = (Read-Host '已经核对的 update.json SHA-256').Trim().ToLowerInvariant()
if ($hash -cnotmatch '^[a-f0-9]{64}$' -or $hash -cne $check.manifest_sha256) { throw '清单摘要不符' }
$dest = Read-Host '尚不存在的新本机目录绝对路径'
$options = @('--sha256', $hash, '--dest', $dest)
$planJson = & $currentExe update prepare @options
if ($LASTEXITCODE -ne 0) { throw '预览失败，请重新核对发布与目录' }
$plan = $planJson | ConvertFrom-Json
if ($plan.operation -cne 'download_update' -or $plan.staged -ne $false -or $plan.plan_id -cnotmatch '^[a-f0-9]{64}$') {
    throw '没有取得下载预览'
}
$plan | Select-Object tag,destination,manifest_sha256,plan_id
$plan.candidate | Select-Object version,revision,program,notices,inventory
```

核对上面显示的版本、提交、三个文件的大小与摘要、目标目录和计划号。决定下载后再执行下一段。`download` 会重新读取发布并匹配计划，收齐并核对内容后才创建新目录。随后从磁盘读回。它不解压 ZIP，也不运行候选程序。

```powershell
$receiptJson = & $currentExe update download @options --expect-plan $plan.plan_id
if ($LASTEXITCODE -ne 0) { throw '下载或暂存未完成，请保留原程序并检查目标目录' }
$receipt = $receiptJson | ConvertFrom-Json
if ($receipt.staged -ne $true -or $receipt.verified -ne $true -or $receipt.verified_files -ne 4) {
    throw '未获得完整的四文件暂存回执'
}
$receipt | Select-Object staged,verified_files,staged_manifest,activated,client_changed
$verifiedJson = & $currentExe update verify --manifest $receipt.staged_manifest --sha256 $hash
if ($LASTEXITCODE -ne 0) { throw '本机离线复核失败，请继续使用原程序' }
$verified = $verifiedJson | ConvertFrom-Json
if ($verified.verified -ne $true -or $verified.verified_files -ne 4 -or $verified.network_used -ne $false) {
    throw '四文件离线复核未完成'
}
$verified.candidate | Select-Object version,revision,program
```

复核使用旧程序。同一数字版本、较低版本或相同 exe 的包都不能暂存。复核后按[交接与回退](offline-update.md#交接与回退)完成切换。每个使用该服务的客户端需要分别重启或重载，并在其中读取 `server.info`。需要恢复时，将该服务指回保留的旧程序、重载客户端并核对原版本。客户端接入和路径切换参数见[本机部署说明](ai-setup.md)。

## 联机范围与失败处理

程序使用 Windows WinHTTP 和系统代理设置，仅在用户发起在线更新动作时对本仓库发送无凭证的 HTTPS GET。API 前缀为 `https://api.github.com/repos/onexs-xsi/exiaor-jlceda-mcp/`。GitHub 或代理可见请求 IP、时间、资源路径和客户端更新用的 User-Agent。请求不带 GitHub 令牌、Cookie、工程内容、客户端配置或本机路径。发布说明中的链接不参与下载。

| 请求 | 用途与流量 |
| --- | --- |
| `releases/latest` | 读取 GitHub 指定的最新公开发布，响应上限 1 MiB。仅接受非草稿、未标记为 GitHub prerelease、标签为三段数字 `vX.Y.Z` 的发布。 |
| `releases/assets/<资产 ID>` | `check` 与 `prepare` 均读取 `update.json`，上限 16 KiB，并比对 GitHub 声明的三个文件长度、摘要。它们不下载 exe。 |
| `commits/vX.Y.Z` | 请求该标签解析到的完整 40 位提交，与清单比对。 |
| 用户确认的 `download` | 重查前述信息，下载 exe（最多 256 MiB）、许可（16 MiB）和成分（8 MiB），再次核对最新发布与标签。资产 API 可直接返回字节，也可经一次受限 HTTPS 跳转到本仓库的 GitHub 发布资产 CDN。 |

一次成功的 `check` 或 `prepare` 各发出 3 个 API GET，一次完整的 `download` 发出 8 个。资产 CDN 的跳转请求另计。程序使用 HTTPS 与 SHA-256 核对内容，发布包没有独立数字签名。下载及核验均不会替换当前 exe、修改客户端、启动候选或自动降级。`update_unpublished` 表示尚无可用的 latest 发布。`update_rate_limited` 或 `update_network` 时可稍后重试。`update_release_changed` 或 `update_changed` 表示原发布或计划已经不匹配，需重新检查、预览。`update_incomplete` 表示新目录未能完整核验。保留现场，继续使用原程序。

## 维护者组装发布资产

在已核实提交的仓库根目录使用 Python 3.11+。先从同一次 Windows x64 桌面版构建记录独立核对提交和 exe SHA-256，并生成该构建的许可与成分清单。打包工具使用构建材料中的三段数字版本，要求 `desktop=true`，不运行待发布程序读取其自报版本。构建与许可材料步骤见[分发材料](../README.md#windows-x64-分发材料)。

```powershell
$exe = Read-Host '同次构建的 exe 本机绝对路径'
$noticesDir = Read-Host 'notices.py 生成目录的本机绝对路径'
$revision = Read-Host '同次构建的完整提交（40 位小写十六进制）'
$exeHash = Read-Host '构建记录中的 exe SHA-256（64 位小写十六进制）'
$out = Read-Host '用于本次发布的全新本机目录绝对路径'
python -B extension/build.py
if ($LASTEXITCODE -ne 0) { throw '扩展打包失败' }
$reader = (Resolve-Path -LiteralPath 'extension/out/jlceda-mcp-reader_v0.4.0.eext' -ErrorAction Stop).Path
python -B packaging/release.py --extension $reader --program $exe --notices-dir $noticesDir --revision $revision --program-sha256 $exeHash --out $out
if ($LASTEXITCODE -ne 0) { throw '发布材料组装失败' }
Get-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt')
```

同一个发布标签应对应上述提交。本例生成七个独立附件，分别为 `exiaor-jlceda-mcp.exe`、`THIRD-PARTY-NOTICES.txt`、`THIRD-PARTY-COMPONENTS.json`、`update.json`、`exiaor-jlceda-mcp-<版本>-windows-x64.zip`、`jlceda-mcp-reader_v0.4.0.eext` 和 `SHA256SUMS.txt`。最后一项列出前六项的 SHA-256。扩展清单须包含非空的 `keywords` 字符串数组。清单、入口脚本和包内 `README.md` 须分别与本次源码中的 `extension.json`、`reader.js` 嵌入 `project.js` 后的内容和 `DETAILS.md` 一致。组装便携包必须提供 `--extension`。插件以相同字节放入 ZIP 的 `extension/` 目录，同时保留独立下载。用户可自行选择 EDA 版本，按需手动导入插件。在线命令要求四个更新文件各自作为同名资产提供。升级清单不包含扩展。ZIP 只有一个顶级目录，内含这四个文件、随包帮助、文件示例和仅供客户端接入的 `scripts/setup-mcp.ps1`。脚本组装并回读材料后即结束。创建标签、发布页面和上传附件由维护者另行执行。已交付的版本及资产应保持原样。
