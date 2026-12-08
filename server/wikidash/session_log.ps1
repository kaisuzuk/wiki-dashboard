# Windows 側で AI と行う作業を、共通の場所に1作業1ファイルで書く（session_log.py の Windows 版。Windows PowerShell 5.1 で動く）。
#
#   session_log.ps1 hook [copilot]
#       VSCode の Copilot のフック（userPromptSubmitted・agentStop）。フックの JSON を標準入力で受け取る。
#       最初の指示で作業のファイルを作り、応答の終わりごとに終了時刻を書く。前の応答の終わりから 30 分あいた指示は別の作業にする。
#   session_log.ps1 note -Title <作業名> [-Summary <進捗>] [-Left <残課題>] [-Related <Wiki のパス>] [-Done]
#       AI がスキルに従って、作業名・進捗・残課題を書く。-Done で作業を終える。
#   session_log.ps1 start [-Title <作業名>]
#       フックのない AI が作業の始まりを書く。終わりは note -Done。
#
# 置き場所は環境変数 WIKIDASH_SESSIONS、なければ %LOCALAPPDATA%\wikidash\sessions。ファイルの形は session_log.py と同じ。
# ダッシュボード（WSL）は /mnt/c/Users/<名前>/AppData/Local/wikidash/sessions を読んで Daily に取り込む。

param(
    [Parameter(Position = 0)][string]$Command,
    [Parameter(Position = 1)][string]$Agent = "copilot",
    [string]$Title,
    [string]$Summary,
    [string]$Left,
    [string]$Related,
    [string]$Cwd,
    [switch]$Done
)

$ErrorActionPreference = "Stop"
$Gap = 30
$FieldOrder = @("リポジトリ", "場所", "AI", "セッション", "開始", "終了", "関連", "状態", "取り込み")
$TimeFmt = "yyyy-MM-dd HH:mm"
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Get-Root {
    if ($env:WIKIDASH_SESSIONS) { return $env:WIKIDASH_SESSIONS }
    return (Join-Path $env:LOCALAPPDATA "wikidash\sessions")
}

function Get-Now { $n = Get-Date; return $n.Date.AddHours($n.Hour).AddMinutes($n.Minute) }

function Get-Repo([string]$dir) {
    $start = [System.IO.Path]::GetFullPath($dir)
    $d = $start
    while ($d) {
        if (Test-Path -LiteralPath (Join-Path $d ".git")) { return $d.TrimEnd("\") }
        $p = Split-Path -Parent $d
        if (-not $p -or $p -eq $d) { break }
        $d = $p
    }
    return $start.TrimEnd("\")
}

function Get-Slug([string]$t) {
    $s = ($t -replace "[^\w.-]+", "_").Trim("_")
    if ($s.Length -gt 40) { $s = $s.Substring(0, 40) }
    if (-not $s) { $s = "x" }
    return $s
}

function Read-Session([string]$path) {
    $s = @{ title = ""; fields = [ordered]@{}; summary = ""; left = "" }
    $sec = $null
    $buf = @{ "進捗" = New-Object System.Collections.ArrayList; "残課題" = New-Object System.Collections.ArrayList }
    foreach ($line in [System.IO.File]::ReadAllLines($path, $Utf8)) {
        if ($line.StartsWith("# ") -and -not $s.title -and $null -eq $sec) { $s.title = $line.Substring(2).Trim(); continue }
        if ($line.StartsWith("## ")) { $sec = $line.Substring(3).Trim(); continue }
        if ($null -eq $sec) {
            if ($line -match "^- ([^:：]+)[:：]\s*(.*)$") { $s.fields[$Matches[1].Trim()] = $Matches[2].Trim() }
        } elseif ($buf.ContainsKey($sec)) { [void]$buf[$sec].Add($line) }
    }
    $s.summary = ($buf["進捗"] -join "`n").Trim()
    $s.left = ($buf["残課題"] -join "`n").Trim()
    return $s
}

function Write-Session([string]$path, $s) {
    $lines = New-Object System.Collections.ArrayList
    [void]$lines.Add("# " + $s.title); [void]$lines.Add("")
    foreach ($k in $FieldOrder) { if ($s.fields.Contains($k) -and $s.fields[$k]) { [void]$lines.Add("- ${k}: " + $s.fields[$k]) } }
    foreach ($x in @("", "## 進捗", "", $s.summary, "", "## 残課題", "", $s.left, "")) { [void]$lines.Add($x) }
    $text = ($lines -join "`n") -replace "\n{3,}", "`n`n"
    $dir = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $tmp = $path + ".tmp"
    [System.IO.File]::WriteAllText($tmp, $text, $Utf8)
    if (Test-Path -LiteralPath $path) { [System.IO.File]::Replace($tmp, $path, $null) } else { [System.IO.File]::Move($tmp, $path) }
}

function Get-Time([string]$v) {
    $t = [datetime]::MinValue
    if ([datetime]::TryParseExact($v, $TimeFmt, $null, [System.Globalization.DateTimeStyles]::None, [ref]$t)) { return $t }
    return $null
}

function Get-Recent([string]$base) {
    $out = @()
    foreach ($k in 0, 1) {
        $d = Join-Path $base ((Get-Date).AddDays(-$k).ToString("yyyy-MM-dd"))
        if (Test-Path -LiteralPath $d) { $out += Get-ChildItem -LiteralPath $d -Filter "*.md" -File }
    }
    return $out | Sort-Object @{ Expression = { $_.Directory.Name } }, @{ Expression = { $_.Name } } -Descending
}

# 続けて書く作業のファイル（同じセッション、なければ同じリポジトリの、まだ取り込まれていない最後のもの）
function Find-Open([string]$base, [datetime]$at, [string]$session, [string]$repo) {
    foreach ($f in (Get-Recent $base)) {
        $s = Read-Session $f.FullName
        $fl = $s.fields
        if ($session -and $fl["セッション"] -ne $session) { continue }
        if (-not $session -and $fl["場所"] -ne $repo) { continue }
        if ($fl["取り込み"] -or $fl["状態"] -eq "終わり") { return $null }
        $start = Get-Time $fl["開始"]
        $end = Get-Time $fl["終了"]
        if ($null -eq $start -or $start.Date -ne $at.Date) { return $null }
        if ($null -ne $end -and ($at - $end).TotalMinutes -ge $Gap) { return $null }
        return @{ path = $f.FullName; s = $s }
    }
    return $null
}

function New-Session([string]$base, [datetime]$at, [string]$repo, [string]$agent, [string]$session, [string]$title) {
    $name = $at.ToString("HHmm") + "-" + (Get-Slug (Split-Path -Leaf $repo)) + "-" + (Get-Slug $session).Substring(0, [Math]::Min(8, (Get-Slug $session).Length))
    $dir = Join-Path $base $at.ToString("yyyy-MM-dd")
    $path = Join-Path $dir "$name.md"
    $n = 2
    while (Test-Path -LiteralPath $path) { $path = Join-Path $dir "$name-$n.md"; $n++ }
    $f = [ordered]@{ "リポジトリ" = (Split-Path -Leaf $repo); "場所" = $repo; "AI" = $agent; "セッション" = $session; "開始" = $at.ToString($TimeFmt) }
    return @{ path = $path; s = @{ title = $title; fields = $f; summary = ""; left = "" } }
}

function Invoke-Hook {
    try { [Console]::InputEncoding = $Utf8 } catch { }
    $raw = [Console]::In.ReadToEnd()
    if (-not $raw) { return }
    $data = $raw | ConvertFrom-Json
    $ev = $data.hookEventName
    if (-not $ev) { $ev = $data.hook_event_name }
    $session = $data.sessionId
    if (-not $session) { $session = $data.session_id }
    $dir = $data.cwd
    if (-not $dir) { $dir = (Get-Location).Path }
    $base = Get-Root; $at = Get-Now; $repo = Get-Repo $dir
    if (-not $session) { $session = "$Agent-" + (Get-Slug (Split-Path -Leaf $repo)) }
    $cur = Find-Open $base $at $session $null
    if ($ev -eq "userPromptSubmitted" -or $ev -eq "UserPromptSubmit") {
        if ($null -eq $cur) { $cur = New-Session $base $at $repo $Agent $session "" }
        $cur.s.fields["終了"] = ""
        Write-Session $cur.path $cur.s
    } elseif (($ev -eq "agentStop" -or $ev -eq "Stop") -and $null -ne $cur) {
        $cur.s.fields["終了"] = $at.ToString($TimeFmt)
        Write-Session $cur.path $cur.s
    }
}

function Invoke-Note {
    $base = Get-Root; $at = Get-Now
    $dir = $Cwd; if (-not $dir) { $dir = (Get-Location).Path }
    $repo = Get-Repo $dir
    $cur = Find-Open $base $at $null $repo
    if ($null -eq $cur) {
        $cur = New-Session $base $at $repo $Agent ("manual-" + $at.ToString("HHmm")) ""
        $cur.s.fields["終了"] = ""
    }
    if ($Title) { $cur.s.title = ($Title -replace "\s+", " ").Trim() }
    if ($PSBoundParameters.ContainsKey("Summary")) { $cur.s.summary = $Summary.Trim() }
    if ($PSBoundParameters.ContainsKey("Left")) { $cur.s.left = $Left.Trim() }
    if ($Related) { $cur.s.fields["関連"] = $Related.Trim() }
    if ($Done) { $cur.s.fields["終了"] = $at.ToString($TimeFmt); $cur.s.fields["状態"] = "終わり" }
    Write-Session $cur.path $cur.s
    Write-Output ("作業の記録を書きました：" + $cur.path)
}

function Invoke-Start {
    $at = Get-Now
    $dir = $Cwd; if (-not $dir) { $dir = (Get-Location).Path }
    $cur = New-Session (Get-Root) $at (Get-Repo $dir) $Agent ("manual-" + $at.ToString("HHmm")) $Title
    $cur.s.fields["終了"] = ""
    Write-Session $cur.path $cur.s
    Write-Output ("作業の記録を始めました：" + $cur.path + "。終えたら note -Done で知らせてください。")
}

switch ($Command) {
    "hook" { try { Invoke-Hook } catch { } ; exit 0 }  # AI の邪魔をしないよう、失敗しても何も出さない
    "note" { Invoke-Note }
    "start" { Invoke-Start }
    default { Write-Error "使い方：session_log.ps1 hook|note|start" }
}
