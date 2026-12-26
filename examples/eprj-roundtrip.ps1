#requires -Version 7.0
<#
.SYNOPSIS
在一个全新目录中创建双页工程、分别修改两页并导出物料与连接证据。无需桌面 EDA。
.PARAMETER Executable
可明确指定程序路径。默认使用脚本同目录的程序，在仓库 examples 下也可使用唯一的本机构建。
.PARAMETER OutputDir
本机绝对路径。上级目录须已存在。脚本不会清理或覆盖已有文件。
.PARAMETER ConfirmWrites
明确同意本次示例的所有写入，跳过逐次提示。中断后请先检查目录，勿重放写入。
#>
param(
    [string]$Executable,
    [Parameter(Mandatory)][string]$OutputDir,
    [switch]$ConfirmWrites
)

$ErrorActionPreference = 'Stop'
if (!$PSBoundParameters.ContainsKey('Executable')) {
    $name = 'exiaor-jlceda-mcp.exe'
    $Executable = Join-Path $PSScriptRoot $name
    if (!(Test-Path -LiteralPath $Executable -PathType Leaf) -and (Split-Path $PSScriptRoot -Leaf) -eq 'examples') {
        $base = Split-Path $PSScriptRoot -Parent
        $candidates = @(foreach ($sub in @('', 'target\release', 'target\debug',
            'target\x86_64-pc-windows-msvc\release', 'target\x86_64-pc-windows-msvc\debug')) {
            $path = [IO.Path]::Combine($base, $sub, $name)
            if (Test-Path -LiteralPath $path -PathType Leaf) { $path }
        })
        if ($candidates.Count -gt 1) { throw '找到多个程序，请用 -Executable 明确指定。' }
        if ($candidates.Count -eq 1) { $Executable = $candidates[0] }
    }
}
if (!$Executable -or !(Test-Path -LiteralPath $Executable -PathType Leaf)) {
    throw '找不到程序，请用 -Executable 指定路径。'
}
$exe = Get-Item -LiteralPath $Executable
if ($exe.PSIsContainer -or $exe.Extension -ne '.exe') { throw '请选择本机可执行文件。' }
if ($OutputDir -notmatch '^[A-Za-z]:[\\/]' -or $OutputDir -match '(^|[\\/])\.{1,2}([\\/]|$)' -or
    $OutputDir.Substring(2) -match '[:*?"<>|]' -or $OutputDir -match '[. ]([\\/]|$)') {
    throw '请指定本机磁盘上的新目录绝对路径。'
}
$root = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($OutputDir))
function Assert-DemoOutput($path) {
    if (Test-Path -LiteralPath $path) { throw "输出位置已存在，请保留原内容并选择新位置 $path。" }
    for ($dir = [IO.Directory]::GetParent($path); $dir; $dir = $dir.Parent) {
        if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw '上级目录必须已存在，且不能经过链接或重解析点。'
        }
    }
}

function Confirm-DemoWrite($message) {
    if (!$ConfirmWrites -and (Read-Host "$message。输入 Y 确认") -ne 'Y') { throw '已停止，已生成的文件保留。' }
}

function Invoke-DemoTool($mode, $id, $body) {
    $raw = $body | ConvertTo-Json -Depth 16 -Compress | & $exe.FullName $mode $id --stdin
    if ($LASTEXITCODE -ne 0 -or !$raw) { throw "$id 未完成，请先检查 $root。" }
    $raw | ConvertFrom-Json
}

function Assert-DemoSnapshot($path, $sha256) {
    $check = Invoke-DemoTool read file.inspect @{path=$path}
    if ($check.project.sha256 -cne $sha256 -or $check.project.ignored_entries -ne 0) {
        throw "工程已变化，请检查 $path。"
    }
}

# 示例显式给出全部默认值，逐项核对，不依赖对象键的序列化顺序。
function Assert-DemoRequest($expected, $actual) {
    if ($expected -is [hashtable] -and @($actual.PSObject.Properties).Count -eq $expected.Count) {
        foreach ($key in $expected.Keys) { Assert-DemoRequest $expected[$key] $actual.$key }
    } elseif ($expected -is [array] -and $actual -is [array] -and $expected.Count -eq $actual.Count) {
        for ($n = 0; $n -lt $expected.Count; $n++) { Assert-DemoRequest $expected[$n] $actual[$n] }
    } elseif ((ConvertTo-Json -InputObject $expected -Compress -Depth 16) -cne
              (ConvertTo-Json -InputObject $actual -Compress -Depth 16)) {
        throw '预览的写入请求与示例不符。'
    }
}

function Write-DemoProject($id, $body, $sourceHash, $expectedPins) {
    if ($id -eq 'file.wiring') { $body.expected_source_sha256 = $sourceHash }
    $p = Invoke-DemoTool read ($id + '_preview') $body
    if ($p.applied -ne $false -or $p.plan_id -cnotmatch '^[0-9]+-[a-f0-9]{64}$' -or
        !$p.plan_id.StartsWith("$($p.expires_unix)-")) { throw '预览未核实。' }
    Assert-DemoRequest $body $p.request
    if ($id -eq 'file.design') {
        $destination = $body.project.output_dir
        $fields = 'entry','board_id','schematic_id','pages','instances','terminals','device_id','symbol_id','footprint_id','units'
        if ($p.pages.Count -ne 2 -or ($p.pages.title -join ',') -cne '接口页,扩展页' -or
            $p.pages[0].wires.Count -ne 1 -or $p.pages[1].wires.Count -ne 0 -or
            ($p.instances.designator -join ',') -cne 'J1,J2,J3' -or ($p.terminals.number -join ',') -cne '01,02' -or
            $p.units.sheet -cne '10 mil' -or $p.units.rotation -cne 'deg') { throw '器件或图页预览不符。' }
        $placements = @($body) + $body.additional_instances
        for ($n = 0; $n -lt $placements.Count; $n++) {
            $i = $p.instances[$n]
            $a = $placements[$n]
            $page = $p.pages | Where-Object { $_.title -ceq $a.page }
            if (!$i.component_id -or !$page.document_id -or $i.document_id -cne $page.document_id -or
                $i.x -ne $a.x -or $i.y -ne $a.y -or $i.rotation -ne $a.rotation -or $i.mirror -ne $a.mirror) {
                throw "实例预览不符 $($a.designator)。"
            }
        }
        $p.instances | Format-Table designator, document_id, component_id, x, y, rotation, mirror | Out-Host
    } else {
        $destination = $body.output_dir
        $fields = 'source_sha256','change','connections','units'
        $impact = $p.connections
        $names = $impact.pin_sample | ForEach-Object { $_.after.designator + '.' + $_.after.number } | Sort-Object
        $c = $p.change
        if ($p.source_sha256 -cne $sourceHash -or $p.units -cne '10 mil' -or
            $c.document_id -cne $body.document_id -or $c.kind -cne $body.change.kind -or !$c.wire_id -or
            $impact.truncated -ne $false -or $impact.pin_sample.Count -ne $expectedPins.Count -or
            $impact.changed_pin_count -ne $expectedPins.Count -or ($names -join ',') -cne ($expectedPins -join ',')) {
            throw '接线预览与目标或预期引脚不符。'
        }
        if ($c.kind -ceq 'add_wire') {
            if (($c.start -join ',') -cne ($body.change.start -join ',') -or
                ($c.end -join ',') -cne ($body.change.end -join ',') -or
                $null -ne $c.old_net -or $c.new_net -cne $body.change.net) { throw '新增导线预览不符。' }
        } elseif ($c.wire_id -cne $body.change.wire_id -or $c.old_net -cne $body.change.old_net -or
                  $c.new_net -cne $body.change.new_net) { throw '网名预览不符。' }
        foreach ($sample in $impact.pin_sample) {
            $pin = @($pins | Where-Object { $_.document_id -ceq $c.document_id -and
                $_.component_id -ceq $sample.component_id -and $_.pin_id -ceq $sample.pin_id })
            if ($sample.document_id -cne $c.document_id -or $pin.Count -ne 1 -or
                $pin[0].designator -cne $sample.after.designator -or $pin[0].number -cne $sample.after.number -or
                ($pin[0].point -join ',') -cne ($sample.after.point -join ',') -or
                $sample.before.net -cne $pin[0].net -or $sample.after.net -cne $c.new_net) { throw '影响引脚不符。' }
        }
        Write-Host "图页 $($body.document_id) · $($body.change.kind) · 影响引脚 $($names -join ', ')"
        $p.change | Format-List wire_id, start, end, old_net, new_net | Out-Host
    }
    Confirm-DemoWrite "$id 写入 $destination"
    Assert-DemoOutput $destination
    if ($sourceHash) { Assert-DemoSnapshot $body.path $sourceHash }
    if ($p.expires_unix -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { throw '计划已过期，未提交。' }
    $r = Invoke-DemoTool write $id @{request=$p.request; plan_id=$p.plan_id}
    if (!$r.applied -or !$r.verified -or $r.plan_id -cne $p.plan_id -or $r.output_dir -cne $destination -or
        $r.output_sha256 -cnotmatch '^[a-f0-9]{64}$') {
        throw "写出未核实，请检查 $destination。"
    }
    foreach ($field in $fields) {
        if ((ConvertTo-Json -InputObject $r.$field -Depth 16 -Compress) -cne
            (ConvertTo-Json -InputObject $p.$field -Depth 16 -Compress)) { throw "写出与预览不符 $field。" }
    }
    $r
}

function Assert-DemoPins($items, $expected) {
    # 局部坐标 (-60,0)、(60,10)。先逆时针旋转，再左右镜像，最后平移。
    # J1.02 和 J3.02 恰好同坐标、同模板引脚，但位于不同图页。
    $points = @{'J1.01'='200,170'; 'J1.02'='320,180'; 'J2.01'='400,180'
                'J2.02'='520,170'; 'J3.01'='310,60'; 'J3.02'='320,180'}
    if ($items.Count -ne 6) { throw '引脚清单不完整。' }
    foreach ($i in $design.instances) {
        foreach ($t in $design.terminals) {
            $key = $i.designator + '.' + $t.number
            $pin = @($items | Where-Object { $_.document_id -ceq $i.document_id -and
                $_.component_id -ceq $i.component_id -and $_.pin_id -ceq $t.pin_id })
            if ($pin.Count -ne 1 -or $pin[0].designator -cne $i.designator -or $pin[0].number -cne $t.number -or
                $pin[0].rotation -ne $i.rotation -or $pin[0].mirrored -ne $i.mirror -or
                ($pin[0].point -join ',') -cne $points[$key] -or $pin[0].device_id -cne $design.device_id -or
                $pin[0].pad_mapping -cne 'number_match' -or $pin[0].net -cne $expected[$key]) {
                throw "引脚不符 $($i.designator).$($t.number)"
            }
        }
    }
}

function Read-DemoPins($copy, $expected) {
    $v = Invoke-DemoTool read file.connections @{path=$copy.output_dir; view='pins'; limit=10}
    if ($v.project.sha256 -cne $copy.output_sha256 -or $v.total -ne 6 -or $v.summary.issues -ne 0 -or
        $v.units.coordinates -cne '10 mil' -or $v.units.rotation -cne 'deg') { throw '工程指纹、几何或引脚数量不符。' }
    Assert-DemoPins $v.items $expected
    $v.items
}

$encoding = [Console]::OutputEncoding
try {
    $OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Assert-DemoOutput $root
    Write-Host "使用程序 $($exe.FullName)"
    Confirm-DemoWrite "新建演示目录 $root"
    Assert-DemoOutput $root
    New-Item -ItemType Directory -Path $root | Out-Null
    $design = Write-DemoProject file.design @{
        project=@{output_dir=(Join-Path $root 'design'); schematic='接口板'; pages=@(
            @{title='接口页'; texts=@(); wires=@(@{start=@(320,180); end=@(400,180); net='SIG'})}
            @{title='扩展页'; texts=@(); wires=@()}
        )}
        page='接口页'; name='信号对'; designator='J1'; value='TEST-A'
        x=260; y=170; rotation=0; mirror=$false; body_width=80; body_height=40; pin_length=20
        additional_instances=@(
            @{page='接口页'; designator='J2'; value='TEST-B'; x=460; y=180; rotation=180; mirror=$true}
            @{page='扩展页'; designator='J3'; value='TEST-A'; x=310; y=120; rotation=90; mirror=$true}
        )
        terminals=@(
            @{number='01'; name='IN'; side='left'; pin_y=0; pad_x=-50; pad_y=0; pad_width=32; pad_height=45}
            @{number='02'; name='OUT'; side='right'; pin_y=10; pad_x=50; pad_y=0; pad_width=32; pad_height=45}
        )
    }
    $expected = @{'J1.02'='SIG'; 'J2.01'='SIG'}
    $pins = Read-DemoPins $design $expected
    $j3 = $pins | Where-Object { $_.designator -ceq 'J3' -and $_.number -ceq '02' }
    $wired = Write-DemoProject file.wiring @{
        path=$design.output_dir; output_dir=(Join-Path $root 'wired'); document_id=$j3.document_id
        change=@{kind='add_wire'; start=$j3.point; end=@(320,240); net='SIG'}
    } $design.output_sha256 @('J3.02')
    $expected['J3.02'] = 'SIG'
    $pins = Read-DemoPins $wired $expected

    # 第二次从第一次的副本继续，保留扩展页的 SIG。
    $main = $design.pages[0]
    $final = Write-DemoProject file.wiring @{
        path=$wired.output_dir; output_dir=(Join-Path $root 'renamed'); document_id=$main.document_id
        change=@{kind='rename_wire'; wire_id=$main.wires[0].wire_id; old_net='SIG'; new_net='SIG_MAIN'}
    } $wired.output_sha256 @('J1.02','J2.01')
    $expected['J1.02'] = $expected['J2.01'] = 'SIG_MAIN'
    Read-DemoPins $final $expected | Format-Table designator, number, point, net, document_id | Out-Host

    $csv = Join-Path $root 'parts.csv'
    $json = Join-Path $root 'connections.json'
    foreach ($item in @(@{format='materials_csv';output=$csv}, @{format='connections_json';output=$json})) {
        Confirm-DemoWrite "导出 $($item.output)"
        Assert-DemoOutput $item.output
        Assert-DemoSnapshot $final.output_dir $final.output_sha256
        $r = Invoke-DemoTool write file.export (@{path=$final.output_dir; scope='project'} + $item)
        if (!$r.readback_verified -or !$r.source_snapshot_rechecked -or $r.project.sha256 -cne $final.output_sha256 -or
            $r.scope -cne 'project' -or $r.format -cne $item.format -or $r.output.Replace('\\?\','') -ne $item.output -or
            $r.bytes -ne (Get-Item -LiteralPath $item.output).Length -or
            $r.selected_pages -ne 2 -or $r.omitted_pages -ne 0 -or
            (Get-FileHash -LiteralPath $item.output -Algorithm SHA256).Hash -ne $r.sha256) { throw '导出范围或摘要不符。' }
    }
    $parts = @(Import-Csv -LiteralPath $csv | Sort-Object designator)
    $net = Get-Content -LiteralPath $json -Raw -Encoding utf8 | ConvertFrom-Json
    if (($parts.designator -join ',') -cne 'J1,J2,J3' -or ($parts.value -join ',') -cne 'TEST-A,TEST-B,TEST-A' -or
        $net.groups.Count -ne 2 -or $net.pins.Count -ne 6 -or $net.issues.Count -ne 0 -or
        $net.units.coordinates -cne '10 mil' -or $net.units.rotation -cne 'degree' -or
        $net.project.sha256 -cne $final.output_sha256) { throw '物料或连接资料不完整。' }
    Assert-DemoPins $net.pins $expected
    foreach ($copy in @($design,$wired,$final)) {
        Assert-DemoSnapshot $copy.output_dir $copy.output_sha256
    }
    Write-Host "已核对原件、两个副本、物料明细和页内连接证据。未验证电气连通。目录 $root"
} finally {
    [Console]::OutputEncoding = $encoding
}
