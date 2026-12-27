# 在本机核验并暂存升级包

Windows x64 MSVC 版本可在中控台的「客户端接入 → 版本与升级」中核对当前程序。终端也可通过当前程序的完整路径运行 `update status`，查看版本、构建提交标记、桌面功能和可执行文件的 SHA-256。提交标记可能为 `unknown`。可在对应 MCP 客户端读取 `server.info`，核对它实际启动的服务。

## 准备输入

将同一正式构建的四个文件放在同一个本地普通目录。当前程序、升级包和暂存目录都应位于本地磁盘。即使网络共享已映射为盘符，也不能用来核验或暂存。不要运行待核验的程序。

- `update.json` 声明包身份、版本、完整提交、目标平台、桌面功能以及另外三个文件的长度与 SHA-256。
- `exiaor-jlceda-mcp.exe` 是待暂存的程序。
- `THIRD-PARTY-NOTICES.txt` 和 `THIRD-PARTY-COMPONENTS.json` 随程序保留。

从独立可信的公告或经审核的构建记录取得 **update.json 本身的 SHA-256**。只从来路不明的包内计算出的摘要不能证明发布者身份。没有可信依据时请停止。此功能不会联网、查找最新版、自动下载或执行候选程序。

## 先预览，另行确认

在中控台输入清单和新目录的绝对路径以及清单摘要，选择「预览升级」。核对当前运行版本、候选清单声明版本、提交、程序摘要和目录后才可选择「暂存到新目录」。此时未运行候选程序，尚未核实其自报版本。修改输入会清除原预览。

在同一个 PowerShell 7 窗口中操作。先选定已核实、正在使用的程序。部署时即使没有将它加入 `PATH`，带空格的完整路径也可以直接调用。若请 AI 协助，可指定只检查这份当前程序与本地升级包。旧程序若不支持 `update status`，请在此停止，无需启动候选程序。

```powershell
$currentExe = (Read-Host '当前已核实程序的本机绝对路径').Trim('"')
if ($currentExe -notmatch '^[A-Za-z]:[\\/]' -or [IO.Path]::GetExtension($currentExe) -ine '.exe') {
    throw '请选择本机盘符上正在使用的 exe 完整路径'
}
$drive = [IO.DriveInfo]::new($currentExe.Substring(0, 3))
if ($drive.DriveType.ToString() -notin @('Removable', 'Fixed', 'Ram') -or -not (Test-Path -LiteralPath $currentExe -PathType Leaf)) {
    throw '当前程序需位于本机可核实的磁盘'
}
$statusJson = & $currentExe update status
if ($LASTEXITCODE -ne 0) { throw '当前程序未能核对版本，请停止' }
$status = $statusJson | ConvertFrom-Json -ErrorAction Stop
if ($status.name -ne 'exiaor-jlceda-mcp' -or $status.staging_supported -ne $true -or $status.sha256 -cnotmatch '^[a-f0-9]{64}$') {
    throw '当前程序没有返回可核实的离线暂存能力，请停止'
}
$status | Select-Object name,version,revision,desktop,sha256
```

确认上一步显示的是预期版本与程序摘要，再使用同一 `$currentExe` 预览升级包。

```powershell
$manifest = Read-Host 'update.json 的本机绝对路径'
$hash = (Read-Host '来自独立可信来源的清单 SHA-256').Trim().ToLowerInvariant()
$dest = Read-Host '未使用的新目录绝对路径'
$package = @('--manifest', $manifest, '--sha256', $hash, '--dest', $dest)
& $currentExe update inspect @package
if ($LASTEXITCODE -ne 0) { throw '升级包预览失败，请停止' }
```

只有核对完成并决定暂存后，才执行第二条命令。输入上一条结果中的完整 `plan_id`。

```powershell
$plan = Read-Host '已核对的完整计划 ID'
& $currentExe update stage @package --expect-plan $plan
```

只接受高于当前程序的三段数字版本。程序摘要须不同，平台和桌面功能须一致。预览会核对清单结构、本项目标识、文件长度与摘要、Windows x64 可执行文件头和交付声明的构建信息。它不能保证新程序运行正常，也不判断远程版本或其他进程是否空闲。

暂存前会重新核验并匹配已确认的计划。目标父目录必须存在，目标目录必须全新。程序只复制上面四个文件，逐件读回。目标被占用、文件变更或核验失败时不会覆盖旧文件。若返回 `update_incomplete`，请保留新目录以便核查，勿运行其中的程序。

## 交接与回退

`staged=true` 只表示暂存成功。当前服务、已打开工程和客户端配置都保持原样。未提供静默切换、自动重启或自动回退。此流程没有 MCP 工具入口。

如另行决定切换，先等待任务结束，核清未决写入，保留可用的旧版本目录和配置备份。获准运行新程序后再用其完整路径执行 `check`，对照版本与构建标记。按[客户端接入说明](ai-setup.md)核对生效的程序路径和服务配置键，保留客户端已有的权限限制。同名异配需要人工复核。重新加载后用客户端的 `server.info` 检查运行版本。若检查失败，停止使用候选程序，恢复已备份的旧程序路径和配置，重载后再次核对。

## 维护者生成清单

先按 [Windows x64 分发材料](../README.md#windows-x64-分发材料) 生成同一次构建的许可与成分清单。维护者应从同一构建记录核对完整提交、版本、目标平台、桌面功能和当次生成的 exe SHA-256，并确认待打包 exe 的字节与该摘要相符。将三件文件放到新的本地普通目录，使用对应提交下的维护脚本生成清单。脚本不会运行程序读取其自报版本。

```powershell
$folder = Read-Host '三件交付文件的本机目录绝对路径'
$revision = Read-Host '40 位小写提交 ID'
$programHash = Read-Host '已核实的 64 位小写程序 SHA-256'
python -B packaging/update_manifest.py $folder --revision $revision --program-sha256 $programHash
```

脚本只新建并回读 `update.json`，打印清单摘要。提交和来源的审核由维护者负责，生成清单不会发布任何文件。
