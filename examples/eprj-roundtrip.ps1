#requires -Version 7.0
<#
.SYNOPSIS
在全新目录中创建双页工程，接线、导出、批量修订并核对声明。另生成文件清单和搬移、改动对照样本。无需桌面 EDA。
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
        throw '返回的请求或核对条件与示例不符。'
    }
}

function Write-DemoProject($id, $body, $sourceHash, $expectedPins) {
    if ($sourceHash) { $body.expected_source_sha256 = $sourceHash }
    $preview = if ($id -eq 'file.batch_apply') { 'file.batch_preview' } else { $id + '_preview' }
    $p = Invoke-DemoTool read $preview $body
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
    } elseif ($id -eq 'file.batch_apply') {
        $destination = $body.output_dir
        $fields = 'source_sha256','expected_output_sha256','change_count','changes','connections'
        $edit, $wire = $p.changes
        $value, $net = $body.changes
        $impact = $p.connections[0]
        $sample = $impact.pin_sample[0]
        if ($p.source_sha256 -cne $sourceHash -or $p.expected_output_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
            $p.change_count -ne 2 -or $p.changes.Count -ne 2 -or $p.connections.Count -ne 1 -or
            $edit.kind -cne 'edit' -or $edit.document_id -cne $value.document_id -or
            $edit.record_type -cne 'ATTR' -or $edit.record_id -cne $value.record_id -or
            $edit.attribute_key -cne 'Value' -or !$edit.revision.file -or $edit.revision.parent_id -cne $j2.component_id -or
            $edit.revision.before -cne $value.old_value -or $edit.revision.after -cne $value.new_value -or
            $wire.kind -cne 'wiring' -or $wire.document_id -cne $net.document_id -or
            $wire.operation -cne $net.change.kind -or $wire.revision.wire_id -cne $net.change.wire_id -or
            $wire.revision.old_net -cne $net.change.old_net -or $wire.revision.new_net -cne $net.change.new_net -or
            $impact.document_id -cne $net.document_id -or $impact.truncated -ne $false -or
            $impact.changed_pin_count -ne 1 -or $impact.pin_sample.Count -ne 1 -or
            $sample.document_id -cne $net.document_id -or $sample.component_id -cne $j3.component_id -or
            $sample.pin_id -cne $j3.pin_id -or $sample.before.net -cne 'SIG' -or $sample.after.net -cne 'SIG_EXT') {
            throw '批量修订预览与目标或影响引脚不符。'
        }
        Write-Host '接口页 J2 的 Value 从 TEST-B 改为 TEST-C，扩展页 J3.02 从 SIG 改为 SIG_EXT。'
        Write-Host "预期工程指纹 $($p.expected_output_sha256)"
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
        $r.output_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        ($id -eq 'file.batch_apply' -and $r.output_sha256 -cne $p.expected_output_sha256)) {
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

function Assert-DemoRevisions($original, $copy) {
    $delta = Invoke-DemoTool read file.diff @{
        path=$original.output_dir; other_path=$copy.output_dir; view='revisions'
        expected_source_sha256=$original.output_sha256; expected_other_sha256=$copy.output_sha256
    }
    if ($delta.before.sha256 -cne $original.output_sha256 -or $delta.after.sha256 -cne $copy.output_sha256 -or
        $delta.view -cne 'revisions' -or $delta.total -ne 2 -or $delta.items.Count -ne 2 -or
        $delta.summary.records -ne 2 -or $delta.summary.unprojected_records -ne 0 -or $delta.summary.conflicts -ne 0) {
        throw '整批修订后的有效记录差异范围不符。'
    }
    foreach ($want in @(
        @{page=$j2.document_id; owner=$j2.component_id; id=$j2.value_attribute_id; key='Value'; old='TEST-B'; new='TEST-C'}
        @{page=$j3.document_id; owner=$wired.change.wire_id; id=$wired.change.attribute_id; key='NET'; old='SIG'; new='SIG_EXT'}
    )) {
        $rows = @($delta.items | Where-Object { $_.document_id -ceq $want.page -and $_.record_id -ceq $want.id })
        $row = $rows[0]
        if ($rows.Count -ne 1 -or $row.change -cne 'modified' -or $row.category -cne 'attribute' -or
            ($row.changed_fields -join ',') -cne 'value' -or $row.other_changed_fields -ne 0 -or
            $row.before.fields.parentId -cne $want.owner -or $row.after.fields.parentId -cne $want.owner -or
            $row.before.fields.key -cne $want.key -or $row.after.fields.key -cne $want.key -or
            $row.before.fields.value -cne $want.old -or $row.after.fields.value -cne $want.new) {
            throw "修订前后差异不符 $($want.key)。"
        }
    }
    Write-Host '两份工程的有效记录只有 J2 的 Value 和扩展页导线的 NET 发生变化。'
}

function Assert-DemoRequirements($copy, $pins, $expected) {
    $source = @{path=$copy.output_dir; expected_source_sha256=$copy.output_sha256}
    $values = Invoke-DemoTool read file.review @{path=$copy.output_dir; view='materials'}
    $ordered = @($values.items | Sort-Object designator)
    if ($values.project.sha256 -cne $copy.output_sha256 -or $values.total -ne 3 -or
        ($ordered.designator -join ',') -cne 'J1,J2,J3' -or
        ($ordered.fields.Value -join ',') -cne 'TEST-A,TEST-C,TEST-A') { throw '批量修订后实例值不符。' }

    # Value 与采购料号分开核对。封装 ID 来自创建回执，针号保留前导零。
    $checks = @(
        foreach ($i in $design.instances) {
            @{kind='material'; document_id=$i.document_id; designator=$i.designator
              footprint_id=$design.footprint_id; footprint_title='信号对'}
        }
        foreach ($pin in $pins) {
            $name = $expected[$pin.designator + '.' + $pin.number]
            $check = @{kind='pin'; document_id=$pin.document_id; designator=$pin.designator
                part_id=$pin.part_id; pin_number=$pin.number; unconnected=(!$name)}
            if ($name) { $check.net = $name }
            $check
        }
    )
    $result = Invoke-DemoTool read file.requirements ($source + @{checks=$checks})
    if ($result.project.sha256 -cne $copy.output_sha256 -or $result.all_matched -ne $true -or
        $result.total -ne 9 -or $result.items.Count -ne 9 -or $result.summary.matched -ne 9) {
        throw '封装与引脚声明未全部吻合。'
    }
    for ($n = 0; $n -lt $checks.Count; $n++) {
        $row = $result.items[$n]
        Assert-DemoRequest $checks[$n] $row.check
        if ($row.index -ne $n -or $row.status -cne 'matched') { throw '逐项核对未通过。' }
        if ($row.check.kind -ceq 'material') {
            if ($row.component_id -cne $design.instances[$n].component_id -or
                $row.fields.footprint_id.status -cne 'matched' -or $row.fields.footprint_title.status -cne 'matched' -or
                $row.fields.footprint_id.actual -cne $design.footprint_id -or
                $row.fields.footprint_title.actual -cne '信号对') { throw '封装引用或标题不符。' }
        } else {
            $pin = $pins[$n - $design.instances.Count]
            if ($row.component_id -cne $pin.component_id -or $row.pin_id -cne $pin.pin_id -or
                $row.observed_net -cne $pin.net -or $row.contact -cne $pin.contact -or
                ($row.point -join ',') -cne ($pin.point -join ',')) { throw '引脚接触证据不符。' }
        }
    }
    Write-Host '三个实例的封装 ID、标题及六个引脚的同页端点要求均吻合。'
    $absent = Invoke-DemoTool read file.requirements ($source + @{checks=@(
        @{kind='material'; document_id=$j2.document_id; designator='J2'; supplier_part='DEMO-02'}
    )})
    if ($absent.project.sha256 -cne $copy.output_sha256 -or $absent.all_matched -ne $false -or
        $absent.summary.missing -ne 1 -or $absent.items[0].component_id -cne $j2.component_id -or
        $absent.items[0].status -cne 'missing' -or $absent.items[0].fields.supplier_part.status -cne 'missing') {
        throw '缺失料号的反例未得到预期结果。'
    }
    Write-Host '单独要求 J2 的 Supplier Part 时结果为 missing，示例没有声明采购料号。'
}

function Copy-DemoProject($copy, $destination, $changedFile) {
    $action = if ($changedFile) { '另建对照样本，复制时将 J2 的 TEST-C 改为 TEST-X' } else { '复制批量修订后的工程' }
    Confirm-DemoWrite "$action 到 $destination"
    Assert-DemoOutput $destination
    Assert-DemoSnapshot $copy.output_dir $copy.output_sha256
    New-Item -ItemType Directory -Path $destination | Out-Null
    # 只枚举刚核对的合成目录。清单里的相对路径不参与创建或读取文件。
    foreach ($item in Get-ChildItem -LiteralPath $copy.output_dir -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '示例目录出现链接。' }
        $relative = [IO.Path]::GetRelativePath($copy.output_dir, $item.FullName)
        $target = Join-Path $destination $relative
        Assert-DemoOutput $target
        if ($item.PSIsContainer) {
            New-Item -ItemType Directory -Path $target | Out-Null
        } elseif ($relative.Replace('\','/') -ceq $changedFile) {
            $raw = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($item.FullName))
            if ([regex]::Matches($raw, 'TEST-C').Count -ne 1) { throw '示例修改点不唯一。' }
            $bytes = [Text.Encoding]::UTF8.GetBytes($raw.Replace('TEST-C','TEST-X'))
            $out = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
            try { $out.Write($bytes, 0, $bytes.Length) } finally { $out.Dispose() }
        } else {
            [IO.File]::Copy($item.FullName, $target, $false)
        }
    }
}

function Test-DemoDelivery($copy, $manifest, $destination, $changedFile) {
    Copy-DemoProject $copy $destination $changedFile
    $result = Invoke-DemoTool read file.verify @{
        path=$destination; manifest_path=$manifest.output; manifest_sha256=$manifest.manifest_sha256; view='differences'
    }
    $count = [int][bool]$changedFile
    if ($result.manifest_sha256 -cne $manifest.manifest_sha256 -or $result.expected_sha256 -cne $copy.output_sha256 -or
        $result.actual_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $result.view -cne 'differences' -or
        $result.coverage_complete -ne $true -or $result.verified -ne (!$changedFile) -or
        $result.recognized_match -ne (!$changedFile) -or $result.counts.same -ne ($manifest.file_count - $count) -or
        $result.counts.changed -ne $count -or $result.total -ne $count -or $result.items.Count -ne $count -or
        $result.counts.added -ne 0 -or $result.counts.missing -ne 0) { throw '交付核对结果不符。' }
    if ($changedFile) {
        $row = $result.items[0]
        if ($result.actual_sha256 -ceq $copy.output_sha256 -or $row.file -cne $changedFile -or $row.status -cne 'changed' -or
            $row.expected_bytes -lt 1 -or $row.expected_bytes -ne $row.actual_bytes -or
            $row.expected_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.actual_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
            $row.expected_sha256 -ceq $row.actual_sha256) {
            throw '未定位到预期的等长内容差异。'
        }
        Assert-DemoSnapshot $destination $result.actual_sha256
        Write-Host "对照样本未通过核对。$changedFile 字节数不变，内容摘要不同。"
    } elseif ($result.actual_sha256 -cne $copy.output_sha256) {
        throw '搬移后工程指纹不符。'
    } else {
        Write-Host "搬移后已逐文件核对 $($manifest.file_count) 份文件。"
    }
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

    # 保留原有物料与连接导出。再从同一份 renamed 原件一次修订两页。
    $j2 = $design.instances[1]
    $batch = Write-DemoProject file.batch_apply @{
        path=$final.output_dir; output_dir=(Join-Path $root 'batch')
        changes=@(
            @{kind='edit'; document_id=$j2.document_id; record_type='ATTR'; record_id=$j2.value_attribute_id
              attribute_key='Value'; old_value='TEST-B'; new_value='TEST-C'}
            @{kind='wiring'; document_id=$j3.document_id
              change=@{kind='rename_wire'; wire_id=$wired.change.wire_id; old_net='SIG'; new_net='SIG_EXT'}}
        )
    } $final.output_sha256
    Assert-DemoRevisions $final $batch
    $expected['J3.02'] = 'SIG_EXT'
    $pins = Read-DemoPins $batch $expected
    Assert-DemoRequirements $batch $pins $expected

    $path = Join-Path $root 'manifest.json'
    Confirm-DemoWrite "生成工程外清单 $path"
    Assert-DemoOutput $path
    $manifest = Invoke-DemoTool write file.manifest @{
        path=$batch.output_dir; output=$path; expected_source_sha256=$batch.output_sha256
    }
    if ($manifest.output -cne $path -or $manifest.source_sha256 -cne $batch.output_sha256 -or
        $manifest.readback_verified -ne $true -or $manifest.coverage_complete -ne $true -or
        $manifest.ignored_entries -ne 0 -or $manifest.file_count -lt 1 -or $manifest.entry -cne $batch.entry -or
        $manifest.bytes -ne (Get-Item -LiteralPath $path).Length -or $manifest.manifest_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        $manifest.manifest_sha256 -ne (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash) { throw '外部清单未核实。' }
    Write-Host "请独立保留清单摘要 $($manifest.manifest_sha256)"
    Test-DemoDelivery $batch $manifest (Join-Path $root 'moved')
    Test-DemoDelivery $batch $manifest (Join-Path $root 'tampered') $batch.changes[0].revision.file
    foreach ($copy in @($design,$wired,$final,$batch)) {
        Assert-DemoSnapshot $copy.output_dir $copy.output_sha256
    }
    Write-Host "原件与修订副本指纹保持不变。示例只核对文件与声明，未验证电气连通或可采购性。目录 $root"
} finally {
    [Console]::OutputEncoding = $encoding
}
