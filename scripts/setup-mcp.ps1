#Requires -Version 7.2
# PowerShell 7 on Windows. Preview never changes a client file.
[CmdletBinding(DefaultParameterSetName='Setup', PositionalBinding=$false)]
param(
    [Parameter(ParameterSetName='Inspect', Mandatory)] [switch]$CheckConfig,
    [Parameter(ParameterSetName='Inspect', Mandatory)]
    [Parameter(ParameterSetName='Setup', Mandatory)]
    [ValidateSet('Json','VSCode','Codex')] [string]$Client,
    [Parameter(ParameterSetName='Inspect', Mandatory)]
    [Parameter(ParameterSetName='Setup', Mandatory)] [string]$Executable,
    [Parameter(ParameterSetName='Inspect')]
    [Parameter(ParameterSetName='Setup')] [string]$ServiceName = 'exiaor-jlceda-mcp',
    [Parameter(ParameterSetName='Setup')] [string]$Sha256,
    [Parameter(ParameterSetName='Setup')] [string]$UpgradeFrom,
    [Parameter(ParameterSetName='Setup')] [string]$FromSha256,
    [Parameter(ParameterSetName='Inspect')]
    [Parameter(ParameterSetName='Setup')] [string]$Python,
    [Parameter(ParameterSetName='Setup')] [string]$ExpectedConfig,
    [Parameter(ParameterSetName='Setup')] [string]$ExpectedPlan,
    [Parameter(ParameterSetName='Setup')] [switch]$AllowAdditionalService,
    [Parameter(ParameterSetName='Setup')]
    [Parameter(ParameterSetName='Inspect', Mandatory)]
    [Parameter(ParameterSetName='Restore', Mandatory)] [string]$ConfigPath,
    [Parameter(ParameterSetName='Setup')]
    [Parameter(ParameterSetName='Restore')] [switch]$Apply,
    [Parameter(ParameterSetName='Restore', Mandatory)] [string]$Restore,
    [Parameter(ParameterSetName='Preflight', Mandatory)] [switch]$Preflight,
    [Parameter(ParameterSetName='Build', Mandatory)] [switch]$Build,
    [Parameter(ParameterSetName='Build', Mandatory)] [string]$SourceCommit,
    [Parameter(ParameterSetName='Build', Mandatory)] [string]$BuildDir,
    [Parameter(ParameterSetName='Preflight')]
    [Parameter(ParameterSetName='Build')] [switch]$WithDesktop,
    [Parameter(ParameterSetName='Build')] [switch]$AllowCargoFetch
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# The service key belongs to the client. The product identity never changes.
$server = 'exiaor-jlceda-mcp'
$bindPlan = $PSBoundParameters.ContainsKey('ExpectedPlan')
$upgrading = $PSBoundParameters.ContainsKey('UpgradeFrom') -or $PSBoundParameters.ContainsKey('FromSha256')
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$failure = '无法完成本机部署，请核对路径、权限和输入。'
$recovery = $null

# Native callers parse one UTF-8 JSON line even if the console's current
# code page cannot represent a path. Leave interactive output unchanged.
function Write-SetupJson($Record, [switch]$Diagnostic) {
    $line = $Record | ConvertTo-Json -Depth 6 -Compress
    if ($Diagnostic) {
        if (![Console]::IsErrorRedirected) { [Console]::Error.WriteLine($line); return }
        $stream = [Console]::OpenStandardError()
    } else {
        if (![Console]::IsOutputRedirected) { Write-Output $line; return }
        $stream = [Console]::OpenStandardOutput()
    }
    $bytes = $utf8.GetBytes($line + [Environment]::NewLine)
    $stream.Write($bytes,0,$bytes.Length)
    $stream.Flush()
}

function Stop-Setup([string]$Reason) {
    $script:failure = $Reason
    throw 'setup_failed'
}

function Get-ByteHash([byte[]]$Bytes) {
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

# Only accept literal paths on local drives. Inspect ancestors as well as the leaf.
function Get-LocalPath([string]$Path, [switch]$MayCreate, [switch]$Directory) {
    # Explorer's Copy as path surrounds a literal path with one pair of quotes.
    if ($Path.Length -gt 1 -and $Path[0] -ceq '"' -and $Path[-1] -ceq '"') {
        $Path = $Path.Substring(1,$Path.Length-2)
    }
    $p = $Path.Replace('/', '\')
    if ($Directory -and $p.EndsWith('\')) { $p = $p.Substring(0,$p.Length-1) }
    if ($p -notmatch '^[A-Za-z]:\\[^\\]' -or $p.Substring(3) -match '[:*?"<>|\p{Cc}]' -or
        $p -match '\$\{|%[^%\\]+%' -or [IO.Path]::GetFullPath($p) -cne $p -or
        [IO.DriveInfo]::new($p.Substring(0,3)).DriveType -notin 'Fixed','Removable') {
        Stop-Setup '请使用本地磁盘上的完整绝对路径，不能含变量、通配符或设备路径。'
    }
    $cursor = $p.Substring(0,3)
    foreach ($name in $p.Substring(3).Split('\')) {
        if (!$name -or $name -match '[. ]$|^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³]) *(?:\.|$)') {
            Stop-Setup '路径含有 Windows 保留名称或不明确的路径段。'
        }
        $cursor = [IO.Path]::Combine($cursor,$name)
        $leaf = $cursor -ceq $p
        try { $attrs = [IO.File]::GetAttributes($cursor) }
        catch [IO.FileNotFoundException] {
            if ($leaf -and $MayCreate) { return $p }
            Stop-Setup '找不到指定文件或父目录。'
        }
        if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or
            [bool]($attrs -band [IO.FileAttributes]::Directory) -ne (!$leaf -or $Directory)) {
            Stop-Setup '不接受链接、重解析点或类型不符的路径。'
        }
    }
    return $p
}

function New-PrivateDirectory([string]$Parent) {
    $path = [IO.Path]::Combine($Parent, '.mcp-setup-' + [guid]::NewGuid().ToString('N'))
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl',
        'ContainerInherit,ObjectInherit','None','Allow'))
    [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($path),$acl)
    return Get-LocalPath $path -Directory
}

function Write-NewBytes([string]$Path,[byte[]]$Bytes) {
    $stream = [IO.File]::Open($Path,'CreateNew','Write','None')
    try { $stream.Write($Bytes,0,$Bytes.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
}

function Read-Config([string]$Path) {
    $p = Get-LocalPath $Path -MayCreate
    if (![IO.File]::Exists($p)) { return @{hash='absent'; bytes=$null} }
    if ([IO.FileInfo]::new($p).Length -gt 4MB) { Stop-Setup '配置超过 4 MiB，未处理。' }
    $bytes = [IO.File]::ReadAllBytes($p)
    return @{hash=Get-ByteHash $bytes; bytes=$bytes}
}

# Pass data through stdin, not the argument list. Never relay another process's diagnostics
# or parse errors: they can contain unrelated service definitions and credentials.
function Invoke-LocalProbe([string]$Program,[string[]]$Arguments,[string]$Data='') {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Program
    $start.WorkingDirectory = [IO.Path]::GetDirectoryName($Program)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $start.RedirectStandardOutput = $start.RedirectStandardError = $true
    $start.StandardInputEncoding = $start.StandardOutputEncoding = $utf8
    foreach ($arg in $Arguments) { $start.ArgumentList.Add($arg) }
    $proc = [Diagnostics.Process]::Start($start)
    try {
        $out = $proc.StandardOutput.ReadToEndAsync()
        $err = $proc.StandardError.ReadToEndAsync()
        $proc.StandardInput.Write($Data)
        $proc.StandardInput.Close()
        if (!$proc.WaitForExit(25000)) { $proc.Kill($true); Stop-Setup '本机校验超时，未修改配置。' }
        if ($proc.ExitCode -ne 0 -or $err.Result.Length -gt 0) {
            Stop-Setup '本机校验未通过。请单独检查程序的 check 应答或 TOML 解析环境。'
        }
        return $out.Result.Trim()
    } finally { $proc.Dispose() }
}

function Get-ProgramVersion([string]$Program) {
    # Compatibility checks only. Trust is established separately before execution.
    $identity = Invoke-LocalProbe $Program @('--version')
    if (!$identity.StartsWith("$server ",[StringComparison]::Ordinal)) {
        Stop-Setup '--version 返回的程序名称不匹配，请核对所选文件。'
    }
    $version = $identity.Substring($server.Length + 1)
    $parsed = $null
    if ($version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?\z' -or
        ![semver]::TryParse($version,[ref]$parsed)) {
        Stop-Setup '--version 未返回有效版本号。'
    }
    return $version
}

function Test-Stdio([string]$Program) {
    $version = Get-ProgramVersion $Program
    try {
        $reply = (Invoke-LocalProbe $Program @('check')) | ConvertFrom-Json -AsHashtable
        $revision = 'unknown'
        if ($reply.ContainsKey('revision')) { $revision = $reply['revision'] }
        $desktop = $null
        if ($reply.ContainsKey('desktop')) { $desktop = $reply['desktop'] }
        $date = [datetime]::MinValue
        $valid = $reply.version -is [string] -and [string]::Equals($version,$reply.version) -and
            (!$reply.ContainsKey('desktop') -or $desktop -is [bool]) -and
            $revision -is [string] -and $revision -cmatch '^(?:[a-f0-9]{12}|unknown)\z' -and
            $reply.protocol -is [string] -and [datetime]::TryParseExact($reply.protocol,'yyyy-MM-dd',
                [Globalization.CultureInfo]::InvariantCulture,'None',[ref]$date) -and
            $reply.ping -is [bool] -and $reply.ping -and $reply.shutdown -is [bool] -and $reply.shutdown -and
            $reply.entries -is [array] -and $reply.entries.Length -eq 4 -and
            [string]::Equals(($reply.entries -join ','),'eda_find,eda_read,eda_schema,eda_write')
    } catch { $valid = $false }
    if (!$valid) { Stop-Setup 'check 无法确认版本一致、stdio 握手、四个入口和正常退出。旧程序可能不支持自检，请核对来源并更新。' }
    return @{version=$reply.version;revision=$revision;desktop=$desktop;protocol=$reply.protocol;entries=$reply.entries;ping=$true;shutdown=$true}
}

# This read-only probe never starts PATH candidates, a build, an editor or a client.
function Get-WebView2Registration {
    # Microsoft Learn, "Distribute your app and the WebView2 Runtime".
    # EdgeUpdate records machine installations in the 32-bit Software view.
    $key = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $denied = $false
    foreach ($hive in 'CurrentUser','LocalMachine') {
        $view = if ($hive -eq 'LocalMachine') { 'Registry32' } else { 'Default' }
        $root = $null
        $product = $null
        try {
            $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            $product = $root.OpenSubKey($key, $false)
            if (!$product) { continue }
            $raw = $product.GetValue('pv', $null, 'DoNotExpandEnvironmentNames')
            if ($null -eq $raw) { continue }
            $version = $null
            if ($product.GetValueKind('pv') -eq 'String' -and $raw -is [string] -and
                [version]::TryParse($raw,[ref]$version) -and $version -gt [version]'0.0.0.0') {
                return 'seen'
            }
        } catch { $denied = $true }
        finally {
            if ($product) { $product.Dispose() }
            if ($root) { $root.Dispose() }
        }
    }
    if ($denied) { return 'unreadable' }
    return 'not_seen'
}

function Get-BuildPreflight {
    if (!$Preflight) { Stop-Setup '请使用 -Preflight 查询本机构建条件。' }
    $found = [ordered]@{ git=$false; cargo=$false; rustc=$false; cl_and_link=$false }
    $source = [IO.Path]::GetDirectoryName($PSScriptRoot)
    $previousFailure = $script:failure
    # Match literal, local PATH entries only. Do not resolve network shares,
    # aliases or links. A candidate's presence does not prove it can run.
    foreach ($entry in ([string]$env:PATH).Split(';',[StringSplitOptions]::RemoveEmptyEntries)) {
        try { $path = Get-LocalPath $entry -Directory }
        catch { continue }
        foreach ($name in 'git','cargo','rustc','cl') {
            if ($name -eq 'cl' -and $found.cl_and_link) { continue }
            if ($name -ne 'cl' -and $found[$name]) { continue }
            try {
                $candidate = [IO.Path]::Combine($path, "$name.exe")
                if (![IO.File]::Exists($candidate)) { continue }
                $null = Get-LocalPath $candidate
                if ($name -eq 'cl') {
                    $null = Get-LocalPath ([IO.Path]::Combine($path,'link.exe'))
                    $found.cl_and_link = $true
                } else { $found[$name] = $true }
            } catch { continue }
        }
    }
    $script:failure = $previousFailure
    $runtime = if ($WithDesktop) { Get-WebView2Registration } else { 'not_requested' }
    return [ordered]@{
        operation='preflight'; schema=1; desktop=[bool]$WithDesktop
        powershell=('{0}.{1}' -f $PSVersionTable.PSVersion.Major,$PSVersionTable.PSVersion.Minor)
        os_arch=[Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
        target='x86_64-pc-windows-msvc'
        local_path_candidates=$found
        source_files=[ordered]@{manifest=[IO.File]::Exists([IO.Path]::Combine($source,'Cargo.toml'))
                               lockfile=[IO.File]::Exists([IO.Path]::Combine($source,'Cargo.lock'))}
        webview2_registration=$runtime; build_verified=$false; client_checked=$false
    }
}

function Build-Server {
    if (!$Build -or $SourceCommit -notmatch '^[a-fA-F0-9]{40}\z') { Stop-Setup '构建需要完整的 40 位 Git 提交号。' }
    $dir = Get-LocalPath $BuildDir -MayCreate -Directory
    if ([IO.Directory]::Exists($dir)) { Stop-Setup '构建目录必须是尚不存在的新目录。' }
    $root = [IO.Path]::GetDirectoryName($PSScriptRoot)
    $git = (Get-Command git.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $cargo = (Get-Command cargo.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $head = & $git --no-replace-objects -C $root rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0 -or $head -ne $SourceCommit) { Stop-Setup '当前 HEAD 与指定提交不一致，未构建。' }
    # Archive only commit contents. Do not build untracked or locally modified source.
    $stage = New-PrivateDirectory ([IO.Path]::GetDirectoryName($dir))
    [IO.Directory]::Move($stage,$dir)
    $archive = [IO.Path]::Combine($dir,'source.zip')
    $source = [IO.Path]::Combine($dir,'source')
    & $git --no-replace-objects -C $root archive --format=zip "--output=$archive" $head
    if ($LASTEXITCODE -ne 0) { Stop-Setup '无法提取指定提交。' }
    [IO.Compression.ZipFile]::ExtractToDirectory($archive,$source)
    $lock = [IO.Path]::Combine($source,'Cargo.lock')
    $lockHash = Get-ByteHash ([IO.File]::ReadAllBytes($lock))
    $mode = if ($AllowCargoFetch) { '--locked' } else { '--frozen' }
    $triple = 'x86_64-pc-windows-msvc'
    $target = [IO.Path]::Combine($dir,'target')
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $cargo
    $start.WorkingDirectory = $source
    $start.UseShellExecute = $false
    $start.Environment['EXIAOR_SOURCE_REVISION'] = $head.ToLowerInvariant()
    foreach ($arg in @('build',$mode,'--release','--no-default-features','--target',$triple,
                       '--target-dir',$target,'--bin',$server)) { $start.ArgumentList.Add($arg) }
    if ($WithDesktop) {
        $start.ArgumentList.Add('--features')
        $start.ArgumentList.Add('desktop')
    }
    $proc = [Diagnostics.Process]::Start($start)
    try {
        $proc.WaitForExit()
        if ($proc.ExitCode -ne 0) { Stop-Setup '构建失败，请查看 Cargo 提示和本机工具链。不会自动切换到联网构建。' }
    } finally { $proc.Dispose() }
    if ((Get-ByteHash ([IO.File]::ReadAllBytes($lock))) -cne $lockHash) { Stop-Setup '构建时锁文件已变化。' }
    $exe = [IO.Path]::Combine($dir,"$server.exe")
    [IO.File]::Copy([IO.Path]::Combine($target,$triple,'release',"$server.exe"),$exe,$false)
    $receipt = [ordered]@{operation='build';commit=$head;lock_sha256=$lockHash;target=$triple;cargo_mode=$mode
        desktop=[bool]$WithDesktop
        executable=$exe;sha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
        check=Test-Stdio $exe}
    if ($receipt.check.revision -cne $head.Substring(0,12)) {
        Stop-Setup '构建所得程序的源码标记与指定提交不一致，请检查本机工具链和构建目录。'
    }
    if ($receipt.check.desktop -isnot [bool] -or $receipt.check.desktop -ne $receipt.desktop) {
        Stop-Setup '无法核对中控台构建选项，请检查本机工具链和构建目录。'
    }
    Write-NewBytes ([IO.Path]::Combine($dir,'origin.json')) ($utf8.GetBytes(($receipt|ConvertTo-Json -Depth 6)))
    return $receipt
}

# JsonDocument validates syntax without coercing other services' dates or numbers.
# Reject duplicate decoded keys, including those escaped with \u.
function Assert-UniqueJson([Text.Json.JsonElement]$Element) {
    if ($Element.ValueKind -eq 'Object') {
        $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($item in $Element.EnumerateObject()) {
            if (!$keys.Add($item.Name)) { Stop-Setup '现有 JSON 含重复键，拒绝合并。' }
            Assert-UniqueJson $item.Value
        }
    } elseif ($Element.ValueKind -eq 'Array') {
        foreach ($item in $Element.EnumerateArray()) { Assert-UniqueJson $item }
    }
}

# Only compare literal command strings. Never expand, stat or execute another service.
function Test-AdditionalService([Text.Json.JsonElement]$Value,[string]$Command) {
    $path = [Text.Json.JsonElement]::new()
    $argsValue = [Text.Json.JsonElement]::new()
    $kind = [Text.Json.JsonElement]::new()
    return $Value.ValueKind -eq 'Object' -and
        $Value.TryGetProperty('command',[ref]$path) -and $path.ValueKind -eq 'String' -and
        [string]::Equals($path.GetString().Replace('/','\'),$Command,[StringComparison]::OrdinalIgnoreCase) -and
        $Value.TryGetProperty('args',[ref]$argsValue) -and $argsValue.ValueKind -eq 'Array' -and
        $argsValue.GetArrayLength() -eq 1 -and $argsValue[0].ValueKind -eq 'String' -and
        [string]::Equals($argsValue[0].GetString(),'serve') -and
        (!$Value.TryGetProperty('type',[ref]$kind) -or
            ($kind.ValueKind -eq 'String' -and [string]::Equals($kind.GetString(),'stdio')))
}

function Open-JsonConfig([string]$Text,[string]$Group) {
    $options = [Text.Json.JsonDocumentOptions]::new()
    if ($Group -ceq 'servers') {
        $options.CommentHandling = 'Skip'
        $options.AllowTrailingCommas = $true
    }
    $bom = if ($Text.StartsWith([char]0xFEFF)) { 1 } else { 0 }
    try { $doc = [Text.Json.JsonDocument]::Parse($Text.Substring($bom),$options) }
    catch { Stop-Setup 'JSON 配置无法解析，请先核对现有文件和客户端类型。' }
    return $doc
}

function Merge-JsonConfig([string]$Text,[string]$Group,[string]$Command,[ref]$Aliases) {
    $doc = Open-JsonConfig $Text $Group
    try {
        $root = $doc.RootElement
        if ($root.ValueKind -ne 'Object') { Stop-Setup 'JSON 配置必须是对象。' }
        Assert-UniqueJson $root
        $container = $root
        $raw = $root.GetRawText()
        $key = $ServiceName | ConvertTo-Json -Compress
        $entry = [ordered]@{command=$Command;args=@('serve')}
        if ($Group -ceq 'servers') { $entry.type = 'stdio' }
        $member = $key + ': ' + ($entry | ConvertTo-Json -Compress)
        $insert = '"' + $Group + '": {' + $member + '}'
        foreach ($item in $root.EnumerateObject()) {
            if ($item.Name -notin 'servers','mcpServers') { continue }
            if ($item.Name -cne $Group -or $item.Value.ValueKind -ne 'Object') {
                Stop-Setup '已有服务集合与所选客户端不匹配。'
            }
            $container = $item.Value
            $raw = $item.ToString()
            $insert = $member
            $same = $false
            foreach ($service in $container.EnumerateObject()) {
                if (![string]::Equals($service.Name,$ServiceName,[StringComparison]::OrdinalIgnoreCase)) {
                    if ($null -ne $Aliases -and (Test-AdditionalService $service.Value $Command)) {
                        $Aliases.Value++
                    }
                    continue
                }
                $v = $service.Value
                try {
                    if ([string]::Equals($service.Name,$ServiceName) -and $v.ValueKind -eq 'Object' -and
                        @($v.EnumerateObject()).Count -eq $entry.Count -and
                        [string]::Equals($v.GetProperty('command').GetString(),$Command) -and
                        $v.GetProperty('args').GetArrayLength() -eq 1 -and
                        [string]::Equals($v.GetProperty('args')[0].GetString(),'serve') -and
                        ($Group -cne 'servers' -or [string]::Equals($v.GetProperty('type').GetString(),'stdio'))) {
                        $same = $true
                        continue
                    }
                } catch { }
                Stop-Setup '同名服务已存在且内容不完全相同，未覆盖。'
            }
            if ($same) { return $Text }
        }
        # Insert in the original object. Preserve all existing whitespace, comments and values.
        $at = $Text.IndexOf($raw,[StringComparison]::Ordinal)
        if ($at -lt 0 -or $at -ne $Text.LastIndexOf($raw,[StringComparison]::Ordinal)) {
            Stop-Setup '无法唯一定位目标 JSON 对象，未修改。'
        }
        $at += $raw.Length - $container.GetRawText().Length
        if ($Text[$at] -cne '{') { Stop-Setup '未找到 JSON 对象起点。' }
        if (@($container.EnumerateObject()).Count) { $insert += ',' }
        return $Text.Insert($at + 1, [Environment]::NewLine + '  ' + $insert + [Environment]::NewLine)
    } finally { $doc.Dispose() }
}

function Merge-TomlConfig([string]$Text,[string]$Snippet,[ref]$Aliases) {
    # Empty lines and standalone comments cannot define or close TOML tables.
    $comments = '\A(?>[ \t]+|\r?\n|#[^\x00-\x08\x0a-\x1f\x7f]*)*\z'
    if ($Text -cmatch $comments) {
        return $Text + [Environment]::NewLine + $Snippet
    }
    # The console copies LF without a final newline; the Windows script emits
    # CRLF with one. Compare the entire table after folding only those variants.
    # A prefix must consist exclusively of blank lines and whole-line comments.
    $view = $Text.Replace("`r`n","`n")
    $table = $Snippet.Replace("`r`n","`n")
    if (!$view.EndsWith("`n",[StringComparison]::Ordinal)) { $view += "`n" }
    $suffix = "`n" + $table
    if ([string]::Equals($view,$table,[StringComparison]::Ordinal) -or
        ($view.EndsWith($suffix,[StringComparison]::Ordinal) -and
         $view.Substring(0,$view.Length-$suffix.Length) -cmatch $comments)) {
        return $Text
    }
    if (!$Python) { Stop-Setup '检查已有 Codex 配置需要 -Python 指向受信任的 Python 3.11+ 解释器。' }
    $interpreter = Get-LocalPath $Python
    if ([IO.Path]::GetFileName($interpreter) -ne 'python.exe') { Stop-Setup '请指定 python.exe。' }
    # Parse in isolated mode with the standard library. Python never receives a path to edit.
    $code = @'
import json, ntpath, sys, tomllib
text, snippet, name = json.loads(sys.stdin.buffer.read().decode("utf-8"))
conf = tomllib.loads(text)
want = tomllib.loads(snippet)["mcp_servers"][name]
group = conf.get("mcp_servers", {})
if (not isinstance(group, dict) or any(k.casefold() == "mcp_servers" and k != "mcp_servers" for k in conf)
        or any(k.casefold() == name.casefold() and k != name for k in group)):
    print("conflict")
else:
    aliases = sum(1 for key, item in group.items()
                  if key != name and isinstance(item, dict) and item.get("type", "stdio") == "stdio"
                  and item.get("args") == ["serve"] and isinstance(item.get("command"), str)
                  and ntpath.normcase(item["command"]) == ntpath.normcase(want["command"]))
    if name in group:
        print("same" if group[name] == want else "conflict", aliases)
    elif tomllib.loads(text + "\n" + snippet)["mcp_servers"][name] == want:
        print("add", aliases)
'@
    $payload = ConvertTo-Json -InputObject @($Text,$Snippet,$ServiceName) -Compress
    $status = Invoke-LocalProbe $interpreter @('-I','-B','-S','-c',$code) $payload
    if ($status -cnotmatch '^(same|add) ([0-9]+)\z') { Stop-Setup 'Codex 配置含冲突的服务定义，未覆盖。' }
    $Aliases.Value = [int]$Matches[2]
    if ($Matches[1] -ceq 'same') { return $Text }
    return $Text + [Environment]::NewLine + $Snippet
}

# The staged file and backup are on the same volume as the target. On a race or
# failed read-back keep the evidence instead of attempting another replacement.
function Publish-Config([string]$Path,[string]$Folder,[string]$Archive,
                        [string]$Before,[string]$After,[byte[]]$Bytes) {
    $script:recovery = [IO.Path]::GetFileName($Folder)
    $stage = [IO.Path]::Combine($Folder,'pending')
    $save = [IO.Path]::Combine($Folder,$Archive)
    if ((Read-Config $save).hash -ne 'absent') { Stop-Setup '备份位置已使用，请先核对现状。' }
    if ($After -ne 'absent') {
        Write-NewBytes $stage $Bytes
        if ((Read-Config $stage).hash -cne $After) { Stop-Setup '临时文件校验失败。' }
    }
    if ((Read-Config $Path).hash -cne $Before) { Stop-Setup '配置已变化，未执行替换。' }
    $script:failure = '配置替换或读回失败，请先检查目标和备份，勿直接重试。'
    if ($Before -eq 'absent') { [IO.File]::Move($stage,$Path,$false) }
    elseif ($After -eq 'absent') { [IO.File]::Move($Path,$save,$false) }
    else { [IO.File]::Replace($stage,$Path,$save,$false) }
    if ((Read-Config $Path).hash -cne $After -or (Read-Config $save).hash -cne $Before) {
        Stop-Setup '目标或备份与预期不同，可能发生并发修改。请保留现场并人工核对。'
    }
}

function Restore-Config {
    $path = Get-LocalPath $ConfigPath
    $parts = $Restore.Split('.')
    $setupRecord = $Restore -cmatch '^v1\.[0-9a-f]{32}\.[0-9a-f]{64}\.(absent|[0-9a-f]{64})\.[0-9a-f]{64}\z'
    $upgradeRecord = $Restore -cmatch '^v2\.[0-9a-f]{32}(?:\.[0-9a-f]{64}){4}\z'
    if ((!$setupRecord -and !$upgradeRecord) -or
        [IO.Path]::GetExtension($path) -notin '.json','.toml' -or
        $parts[2] -cne (Get-ByteHash $utf8.GetBytes($path))) {
        Stop-Setup '还原标识无效或与配置路径不符。'
    }
    $folder = Get-LocalPath ([IO.Path]::Combine([IO.Path]::GetDirectoryName($path),".mcp-setup-$($parts[1])")) -Directory
    $saved = Read-Config ([IO.Path]::Combine($folder,'before'))
    $token = Read-Config ([IO.Path]::Combine($folder,'undo.txt'))
    if ($token.hash -cne (Get-ByteHash $utf8.GetBytes($Restore)) -or $saved.hash -cne $parts[3] -or
        (Read-Config $path).hash -cne $parts[4]) {
        Stop-Setup '当前文件或备份与部署记录不符，未还原。'
    }
    $result = [ordered]@{operation='restore';config_path=$path;before_sha256=$parts[4]
        after_sha256=$saved.hash;applied=[bool]$Apply;backup=$folder}
    $handle = $null
    try {
        if ($upgradeRecord) {
            # Never activate a path whose former program has changed or disappeared.
            $receipt = Read-Config ([IO.Path]::Combine($folder,'previous.json'))
            if ($receipt.hash -cne $parts[5]) { Stop-Setup '升级记录与原程序凭据不符，未还原。' }
            $previous = $utf8.GetString($receipt.bytes) | ConvertFrom-Json -AsHashtable
            $exe = Get-LocalPath $previous.program
            $handle = [IO.File]::Open($exe,'Open','Read','Read')
            $hash = (Get-FileHash -InputStream $handle -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($hash -cne $previous.sha256) { Stop-Setup '原程序已变更，未还原客户端配置。' }
            $result.previous_executable = $exe
            $result.previous_sha256 = $hash
        }
        if ($Apply) { Publish-Config $path $folder 'after' $parts[4] $saved.hash $saved.bytes }
        return $result
    } finally { if ($null -ne $handle) { $handle.Dispose() } }
}

function Get-ClientPath {
    $path = Get-LocalPath $ConfigPath -MayCreate
    if ($Client -eq 'Json' -and [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($path)) -eq '.vscode') {
        Stop-Setup 'VS Code 工作区请用 -Client VSCode 并指定 .vscode\mcp.json。'
    }
    if (($Client -eq 'Json' -and [IO.Path]::GetExtension($path) -ne '.json') -or
        ($Client -eq 'VSCode' -and [IO.Path]::GetFileName($path) -ne 'mcp.json') -or
        ($Client -eq 'Codex' -and [IO.Path]::GetFileName($path) -ne 'config.toml')) {
        Stop-Setup '目标文件名与所选客户端不符。'
    }
    return $path
}

function Get-CodexSnippet([string]$Program) {
    $snippet = @("[mcp_servers.$ServiceName]",('command = "' + $Program.Replace('\','\\') + '"'),
                 'args = ["serve"]','') -join [Environment]::NewLine
    return $snippet
}

# Read just the selected entry. Never run the recorded command, resolve
# placeholders, discover a client path or return values from another service.
function Test-JsonService([string]$Text,[string]$Program,[hashtable]$Report) {
    $group = if ($Client -eq 'VSCode') { 'servers' } else { 'mcpServers' }
    $doc = Open-JsonConfig $Text $group
    try {
        $root = $doc.RootElement
        if ($root.ValueKind -ne 'Object') { Stop-Setup 'JSON 配置必须是对象。' }
        Assert-UniqueJson $root
        $servers = [Text.Json.JsonElement]::new()
        if (!$root.TryGetProperty($group,[ref]$servers)) {
            $Report.issues += if ($root.TryGetProperty('mcpServers',[ref]$servers) -or
                                 $root.TryGetProperty('servers',[ref]$servers)) { 'wrong_group' }
                              else { 'missing_group' }
            return
        }
        if ($servers.ValueKind -ne 'Object') { $Report.issues += 'invalid_group'; return }
        $matchesByName = @($servers.EnumerateObject() | Where-Object {
            [string]::Equals($_.Name,$ServiceName,[StringComparison]::OrdinalIgnoreCase)
        })
        if ($matchesByName.Count -eq 0) { $Report.issues += 'missing_service'; return }
        if ($matchesByName.Count -ne 1 -or ![string]::Equals($matchesByName[0].Name,$ServiceName)) {
            $Report.issues += 'name_conflict'
            return
        }
        $entry = $matchesByName[0].Value
        if ($entry.ValueKind -ne 'Object') { $Report.issues += 'invalid_service'; return }
        $v = [Text.Json.JsonElement]::new()
        if (!$entry.TryGetProperty('command',[ref]$v) -or $v.ValueKind -ne 'String' -or
            ![string]::Equals($v.GetString().Replace('/','\'),$Program,[StringComparison]::OrdinalIgnoreCase)) {
            $Report.issues += 'command_mismatch'
        }
        if (!$entry.TryGetProperty('args',[ref]$v) -or $v.ValueKind -ne 'Array' -or
            $v.GetArrayLength() -ne 1 -or $v[0].ValueKind -ne 'String' -or
            ![string]::Equals($v[0].GetString(),'serve')) {
            $Report.issues += 'args_mismatch'
        }
        $transport = if ($entry.TryGetProperty('type',[ref]$v)) {
            $v.ValueKind -eq 'String' -and [string]::Equals($v.GetString(),'stdio')
        } else { $Client -eq 'Json' }
        if (!$transport -or $entry.TryGetProperty('url',[ref]$v)) { $Report.issues += 'transport_mismatch' }
        foreach ($key in 'enabled','disabled') {
            if (!$entry.TryGetProperty($key,[ref]$v)) { continue }
            if ($v.ValueKind -notin 'True','False') { $Report.issues += 'invalid_switch' }
            elseif ($v.GetBoolean() -eq ($key -eq 'disabled')) { $Report.issues += 'disabled_setting' }
        }
    } finally { $doc.Dispose() }
}

function Test-CodexService([string]$Text,[string]$Program,[hashtable]$Report) {
    if (!$Python) {
        # Only the exact generated table and an otherwise empty file have a
        # safe interpretation without a TOML parser. This never publishes it.
        $aliases = 0
        $view = Merge-TomlConfig $Text (Get-CodexSnippet $Program) ([ref]$aliases)
        if (![string]::Equals($Text,$view)) { $Report.issues += 'missing_service' }
        return
    }
    $interpreter = Get-LocalPath $Python
    if ([IO.Path]::GetFileName($interpreter) -ne 'python.exe') { Stop-Setup '请指定 python.exe。' }
    # Parse through stdin in isolated mode. Emit fixed issue codes and the
    # names of this product's four known entries only, even for malformed input.
    $code = @'
import json, sys, tomllib
text, name, exe, known = json.loads(sys.stdin.buffer.read().decode("utf-8"))
conf = tomllib.loads(text)
def issues():
    if "mcp_servers" not in conf:
        return ["wrong_group" if "mcpServers" in conf or "servers" in conf else "missing_group"]
    group = conf["mcp_servers"]
    if not isinstance(group, dict):
        return ["invalid_group"]
    names = [k for k in group if k.casefold() == name.casefold()]
    if not names:
        return ["missing_service"]
    if names != [name]:
        return ["name_conflict"]
    entry = group[name]
    if not isinstance(entry, dict):
        return ["invalid_service"]
    found = []
    cmd = entry.get("command")
    if not isinstance(cmd, str) or cmd.replace("/", "\\").lower() != exe.lower():
        found.append("command_mismatch")
    if entry.get("args") != ["serve"]:
        found.append("args_mismatch")
    if "url" in entry or entry.get("type", "stdio") != "stdio":
        found.append("transport_mismatch")
    if not isinstance(entry.get("enabled", True), bool):
        found.append("invalid_switch")
    elif entry.get("enabled") is False:
        found.append("disabled_setting")
    for key in ("enabled_tools", "disabled_tools"):
        if key not in entry:
            continue
        names = entry[key]
        if not isinstance(names, list) or not all(isinstance(t, str) for t in names):
            found.append("invalid_tool_policy")
            continue
        denied = [t for t in known if (t in names) == (key == "disabled_tools")]
        if denied:
            found.append("denylist_restricted" if key == "disabled_tools" else "allowlist_restricted")
            restricted.update(denied)
    return found
restricted = set()
print(json.dumps({"issues": issues(), "blocked_tools": sorted(restricted)}))
'@
    $tools = @('eda_find','eda_read','eda_schema','eda_write')
    $payload = ConvertTo-Json -InputObject @($Text,$ServiceName,$Program,$tools) -Compress
    $reply = Invoke-LocalProbe $interpreter @('-I','-B','-S','-c',$code) $payload
    $summary = $reply | ConvertFrom-Json -AsHashtable
    $allowed = @('wrong_group','missing_group','invalid_group','missing_service','name_conflict',
        'invalid_service','command_mismatch','args_mismatch','transport_mismatch','invalid_switch',
        'disabled_setting','invalid_tool_policy','allowlist_restricted','denylist_restricted')
    if ($summary.issues -isnot [array] -or $summary.blocked_tools -isnot [array]) {
        Stop-Setup '无法核对 TOML 诊断结果。'
    }
    foreach ($issue in $summary.issues) {
        if ($issue -isnot [string] -or !$allowed.Contains($issue)) { Stop-Setup '未知的 TOML 诊断项。' }
        $Report.issues += $issue
    }
    foreach ($tool in $summary.blocked_tools) {
        if ($tool -isnot [string] -or !$tools.Contains($tool)) { Stop-Setup '未知的 TOML 诊断入口。' }
        $Report.blocked_tools += $tool
    }
}

function Get-ClientCheck([string]$Program) {
    $result = @{operation='check_config';client=$Client;status='attention';issues=@();blocked_tools=@()
        applied=$false;runtime_verified=$false;permissions_verified=$false}
    if (![IO.File]::Exists($Program)) { $result.issues += 'executable_missing' }
    $raw = Read-Config (Get-ClientPath)
    if ($raw.hash -eq 'absent') { $result.issues += 'config_missing' }
    elseif ($Client -eq 'Codex') { Test-CodexService ($utf8.GetString($raw.bytes)) $Program $result }
    else { Test-JsonService ($utf8.GetString($raw.bytes)) $Program $result }
    $result.issues = @($result.issues | Select-Object -Unique)
    if (!$result.issues.Count) { $result.status = 'match' }
    return $result
}

# Preserve existing permissions, environment, aliases and caller formatting.
# Resolve only the two explicitly selected programs, never a path from config.
function Assert-UpgradeEntry([string]$Text,[string]$Program) {
    $report = @{issues=@();blocked_tools=@()}
    if ($Client -eq 'Codex') { Test-CodexService $Text $Program $report }
    else { Test-JsonService $Text $Program $report }
    foreach ($issue in $report.issues) {
        if ($issue -notin 'disabled_setting','allowlist_restricted','denylist_restricted') {
            Stop-Setup '所选服务未唯一指向指定程序和 serve 参数，或不是有效的 stdio 服务。未覆盖配置。'
        }
    }
}

function Find-OnlyFragment([string]$Text,[string]$Fragment) {
    $index = $Text.IndexOf($Fragment,[StringComparison]::Ordinal)
    if (!$Fragment -or $index -lt 0 -or $index -ne $Text.LastIndexOf($Fragment,[StringComparison]::Ordinal)) {
        Stop-Setup '无法唯一定位配置中的目标字段，未修改。'
    }
    return $index
}

function Get-UpgradeText([string]$Text,[string]$PreviousProgram,[string]$Program) {
    Assert-UpgradeEntry $Text $PreviousProgram
    if ($Client -eq 'Codex') {
        # Edit exactly one single-line command under the named explicit table.
        # Validate the selected service semantically both before and after.
        $key = [regex]::Escape($ServiceName)
        $header = '(?m)^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:{0}|"{0}"|''{0}'')[ \t]*\][ \t]*(?:#[^\r\n]*)?\r?$' -f $key
        $tables = [regex]::Matches($Text,$header)
        if ($tables.Count -ne 1) { Stop-Setup '升级需要唯一的 Codex 服务表，未修改。' }
        $start = $tables[0].Index + $tables[0].Length
        $rest = $Text.Substring($start)
        $end = [regex]::Match($rest,'(?m)^[ \t]*\[')
        if ($end.Success) { $rest = $rest.Substring(0,$end.Index) }
        $field = '(?m)^[ \t]*command[ \t]*=[ \t]*(?<value>"(?:[^"\\\r\n]|\\[^\r\n])*"|''[^''\r\n]*'')[ \t]*(?:#[^\r\n]*)?\r?$'
        $hits = [regex]::Matches($rest,$field)
        if ($hits.Count -ne 1) { Stop-Setup 'Codex 升级只支持服务表内独立一行的 command 字符串。' }
        $value = $hits[0].Groups['value']
        $offset = $start + $value.Index
        $length = $value.Length
        $next = '"' + $Program.Replace('\','\\') + '"'
    } else {
        $group = if ($Client -eq 'VSCode') { 'servers' } else { 'mcpServers' }
        $doc = Open-JsonConfig $Text $group
        try {
            $root = $doc.RootElement
            if (@($root.EnumerateObject() | Where-Object { $_.Name -in 'servers','mcpServers' }).Count -ne 1) {
                Stop-Setup '配置包含多个服务集合，未切换。'
            }
            $servers = $root.GetProperty($group)
            $service = @($servers.EnumerateObject() | Where-Object { $_.Name -ceq $ServiceName })[0]
            $member = @($service.Value.EnumerateObject() | Where-Object { $_.Name -ceq 'command' })[0]
            $raw = $member.Value.GetRawText()
            $offset = Find-OnlyFragment $Text $service.ToString()
            $offset += Find-OnlyFragment $service.ToString() $member.ToString()
            $offset += $member.ToString().Length - $raw.Length
            $length = $raw.Length
            if (![string]::Equals($Text.Substring($offset,$length),$raw,[StringComparison]::Ordinal)) {
                Stop-Setup '无法定位原命令字符串，未切换。'
            }
            $next = ConvertTo-Json -InputObject $Program -Compress
        } finally { $doc.Dispose() }
    }
    $revised = $Text.Remove($offset,$length).Insert($offset,$next)
    Assert-UpgradeEntry $revised $Program
    return $revised
}

function Set-ClientConfig([string]$Program,[string]$Hash,[string]$PreviousProgram,[string]$PreviousHash) {
    if ($upgrading -and (!$ConfigPath -or !$Sha256 -or $AllowAdditionalService -or ($Apply -and !$bindPlan))) {
        Stop-Setup '升级只切换已存在的服务。请指定配置、新旧程序及两份可信摘要，应用时须绑定预览计划。'
    }
    if ($Apply -and ![string]::Equals($ServiceName,$server) -and !$bindPlan) {
        Stop-Setup '写入自定义服务名还须指定该名称预览返回的 -ExpectedPlan。'
    }
    if ($Apply -and (!$ConfigPath -or !$ExpectedConfig -or !$Sha256)) {
        Stop-Setup '合并需要 -ConfigPath、-Sha256 和预览返回的 -ExpectedConfig。'
    }
    if ($Sha256 -and ($Sha256 -notmatch '^[0-9a-f]{64}\z' -or $Sha256 -ne $Hash)) {
        Stop-Setup '可执行文件 SHA-256 不符，未执行。'
    }
    $before = @{hash=$null}
    $path = $null
    if ($ConfigPath) {
        $path = Get-ClientPath
        $before = Read-Config $path
    }
    if ($ExpectedConfig -and ($ExpectedConfig -notmatch '^(absent|[a-f0-9]{64})\z' -or $ExpectedConfig -ne $before.hash)) {
        Stop-Setup '配置与预览时不同，请重新核对。'
    }
    if ($Client -eq 'Codex') {
        $snippet = Get-CodexSnippet $Program
    } else {
        $group = if ($Client -eq 'VSCode') { 'servers' } else { 'mcpServers' }
        $snippet = (Merge-JsonConfig '{}' $group $Program) + [Environment]::NewLine
    }
    $aliasCount = 0
    $result = [ordered]@{operation='setup';client=$Client;service=$ServiceName;executable=$Program;sha256=$Hash
        alias_count=$null;alias_warning=$null;allow_additional_service=[bool]$AllowAdditionalService
        check=$null;snippet=$snippet;config_path=$path;before_sha256=$before.hash
        after_sha256=$null;plan_id=$null;change='snippet';applied=$false}
    if ($path) {
        if ($upgrading) {
            if ($before.hash -eq 'absent') { Stop-Setup '升级需要已有配置及服务定义，未新建文件。' }
            $next = Get-UpgradeText ($utf8.GetString($before.bytes)) $PreviousProgram $Program
            $result.operation = 'upgrade'
            $result.change = 'switch'
            $result.previous_executable = $PreviousProgram
            $result.previous_sha256 = $PreviousHash
        }
        elseif ($before.hash -eq 'absent') { $next = $snippet; $result.change = 'create' }
        else {
            $text = $utf8.GetString($before.bytes)
            $next = if ($Client -eq 'Codex') { Merge-TomlConfig $text $snippet ([ref]$aliasCount) }
                    else { Merge-JsonConfig $text $group $Program ([ref]$aliasCount) }
            $result.change = 'merge'
        }
        if (!$upgrading -and $Client -ne 'Codex' -and ![string]::Equals((Merge-JsonConfig $next $group $Program),$next)) {
            Stop-Setup '新配置未能读回预期的服务定义。'
        }
        $bytes = $utf8.GetBytes($next)
        if ($bytes.Length -gt 4MB) { Stop-Setup '合并后配置超过 4 MiB，未修改。' }
        $result.after_sha256 = Get-ByteHash $bytes
        if ($result.after_sha256 -ceq $before.hash) { $result.change = 'unchanged' }
        $result.alias_count = $aliasCount
        if ($aliasCount -gt 0) {
            $result.alias_warning = '其他服务名已配置相同程序和 serve 参数。未核实其环境和启用状态，将保留原配置。'
            if ($result.change -ne 'unchanged' -and !$AllowAdditionalService) {
                $result.alias_warning += '建议沿用原别名。如确需新增，请用 -AllowAdditionalService 重新预览。'
                if ($Apply) { Stop-Setup $result.alias_warning }
            }
        }
        # Keep the original byte precondition and optionally bind the reviewed
        # client, paths and resulting bytes too. Local paths exclude controls.
        $plan = @('mcp-setup-v2',$Client.ToLowerInvariant(),$ServiceName,$path,$Program,$Hash,
                  $before.hash,$result.after_sha256) -join [char]10
        if ($AllowAdditionalService) { $plan = @($plan, 'allow-additional-service') -join [char]10 }
        if ($upgrading) { $plan = @('upgrade-v1', $plan, $PreviousProgram, $PreviousHash) -join [char]10 }
        $result.plan_id = Get-ByteHash $utf8.GetBytes($plan)
    }
    if ($AllowAdditionalService -and (!$aliasCount -or ($Apply -and !$bindPlan))) {
        Stop-Setup '仅在发现同一程序的其他别名时使用 -AllowAdditionalService。写入还须指定该次重新预览的 -ExpectedPlan。'
    }
    if ($bindPlan -and ($ExpectedPlan -cnotmatch '^[0-9a-f]{64}\z' -or $ExpectedPlan -cne $result.plan_id)) {
        Stop-Setup '预览标识与程序、客户端、服务名、配置路径或内容不一致，未修改配置。'
    }
    # Only the replacement needs a new server probe. Some existing programs
    # can report a version but have no standalone check command.
    if ($upgrading) { $result.previous_check = @{version=Get-ProgramVersion $PreviousProgram;stdio_checked=$false} }
    if ($Sha256) { $result.check = Test-Stdio $Program }
    if ($upgrading -and (([semver]$result.check.version -le [semver]$result.previous_check.version) -or
        $result.change -cne 'switch')) {
        Stop-Setup '只允许切换到更高版本。核实旧程序与新版来源，回退请用原升级回执。'
    }
    if ($Apply -and $result.change -ne 'unchanged') {
        $folder = New-PrivateDirectory ([IO.Path]::GetDirectoryName($path))
        $nonce = [IO.Path]::GetFileName($folder).Substring('.mcp-setup-'.Length)
        $token = @('v1',$nonce,(Get-ByteHash $utf8.GetBytes($path)),$before.hash,$result.after_sha256) -join '.'
        if ($upgrading) {
            $receipt = $utf8.GetBytes((@{program=$PreviousProgram;sha256=$PreviousHash} | ConvertTo-Json -Compress))
            Write-NewBytes ([IO.Path]::Combine($folder,'previous.json')) $receipt
            $token = 'v2' + $token.Substring(2) + '.' + (Get-ByteHash $receipt)
        }
        Write-NewBytes ([IO.Path]::Combine($folder,'undo.txt')) ($utf8.GetBytes($token))
        Publish-Config $path $folder 'before' $before.hash $result.after_sha256 $bytes
        $result.applied = $true
        $result.backup = $folder
        $result.restore_token = $token
    }
    return $result
}

try {
    if (!$IsWindows) { Stop-Setup '请在 Windows 的 PowerShell 7.2 或更新版本运行。' }
    $answer = switch ($PSCmdlet.ParameterSetName) {
        'Preflight' { Get-BuildPreflight }
        'Build'   { Build-Server }
        'Restore' { Restore-Config }
        { $_ -in 'Setup','Inspect' } {
            # A literal TOML key and a plain JSON/JavaScript object member.
            # A leading underscore is excluded, including __proto__ and legacy accessors.
            if ($ServiceName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}\z' -or
                $ServiceName -in 'constructor','prototype','toString','toLocaleString','valueOf',
                                 'hasOwnProperty','isPrototypeOf','propertyIsEnumerable') {
                Stop-Setup '服务名限 1 至 32 位 ASCII 英文、数字、下划线或连字符，首位须为英文或数字，不能使用原型保留名。'
            }
            $inspect = $PSCmdlet.ParameterSetName -eq 'Inspect'
            $exe = Get-LocalPath $Executable -MayCreate:$inspect
            if ([IO.Path]::GetExtension($exe) -ne '.exe') { Stop-Setup '请指定本地 .exe 文件。' }
            if ($inspect) {
                Get-ClientCheck $exe
                break
            }
            $handle = [IO.File]::Open($exe,'Open','Read','Read')
            try {
                $hash = (Get-FileHash -InputStream $handle -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($upgrading) {
                    if (!$UpgradeFrom -or $FromSha256 -notmatch '^[a-f0-9]{64}\z') {
                        Stop-Setup '升级须同时提供 -UpgradeFrom 和 -FromSha256，使用独立核实的原程序与摘要。'
                    }
                    $previous = Get-LocalPath $UpgradeFrom
                    if ([IO.Path]::GetExtension($previous) -ne '.exe' -or $previous -eq $exe -or $FromSha256 -eq $hash) {
                        Stop-Setup '请保留原程序，选择不同目录的新版可执行文件。'
                    }
                    $prior = [IO.File]::Open($previous,'Open','Read','Read')
                    try {
                        $oldHash = (Get-FileHash -InputStream $prior -Algorithm SHA256).Hash.ToLowerInvariant()
                        if ($oldHash -ne $FromSha256) { Stop-Setup '原程序摘要不符，未运行程序或修改配置。' }
                        Set-ClientConfig $exe $hash $previous $oldHash
                    } finally { $prior.Dispose() }
                } else { Set-ClientConfig $exe $hash }
            } finally { $handle.Dispose() }
        }
    }
    Write-SetupJson $answer
    if ($PSCmdlet.ParameterSetName -eq 'Inspect' -and $answer.status -ne 'match') { exit 3 }
    exit 0
} catch {
    if ($recovery) { $failure += ' 请在配置文件同级目录查看 backup_name 指定的文件夹。' }
    Write-SetupJson @{error=$failure;backup_name=$recovery;line=$_.InvocationInfo.ScriptLineNumber} -Diagnostic
    exit 1
}
