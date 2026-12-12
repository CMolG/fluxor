# preTool (every tool) -- Officium heartbeat, the PowerShell twin of officium-heartbeat.sh: keeps the
# card an agent works lit on Officium's board, at zero model tokens.
#
# One status line from the tool call, at most one per OFFICIUM_HEARTBEAT_INTERVAL seconds (default
# 10); a shell call also starts a ticker that re-beats "<description>, 3m12s" every
# OFFICIUM_HEARTBEAT_TICK seconds (default 30) until officium-heartbeat-done stops it, and that gives
# up on its own after 11 minutes, or within one tick once CLAUDE_PID (its client) is gone. A call that goes to the background keeps its ticker past its
# postTool, which records the task id in the ticker's file, for up to OFFICIUM_HEARTBEAT_BG_MAX
# seconds (default 7200), until officium-heartbeat-done-prompt (the task's notification) or
# officium-heartbeat-done-stop (a turn ending with the task no longer running) stops it. Each beat
# carries the model and effort of the transcript's last assistant line. Installing it is the opt-in;
# with no token it says so once per session and sends nothing. Token: OFFICIUM_HEARTBEAT_TOKEN, or
# the file OFFICIUM_HEARTBEAT_TOKEN_FILE (default ~/.config/officium/heartbeat-token). Machine:
# OFFICIUM_MACHINE, else COMPUTERNAME, else the host name. API: OFFICIUM_API_URL, else `apiUrl` in
# <harness>/config/backlog.json, else https://javadaba.com/api. The request runs in a detached process, so it never holds a tool; the token stays
# inside the process, never on a command line.
#
#   officium-heartbeat.ps1                               the hook (stdin: the client's JSON)
#   officium-heartbeat.ps1 send <session> <b64 text> <b64 transcript>   one detached beat
#   officium-heartbeat.ps1 tick <session> <call> <b64 text> <b64 transcript>   the long-call ticker

param([string]$Mode = '', [string]$Session = '', [string]$Arg1 = '', [string]$Arg2 = '', [string]$Arg3 = '')
$ErrorActionPreference = 'SilentlyContinue'

function Read-Token {
  $t = [string]$env:OFFICIUM_HEARTBEAT_TOKEN
  if (-not $t) {
    $file = $env:OFFICIUM_HEARTBEAT_TOKEN_FILE
    if (-not $file) { $file = Join-Path (Get-HomeDir) '.config/officium/heartbeat-token' }
    if (Test-Path -LiteralPath $file -PathType Leaf) { $t = [string](Get-Content -LiteralPath $file -TotalCount 1) }
  }
  return ($t -replace '\s', '')
}
function Get-HomeDir { if ($env:HOME) { return $env:HOME } return $HOME }
function Get-StateDir([string]$Name) {
  $root = $env:XDG_RUNTIME_DIR
  if (-not $root) { $root = Join-Path (Get-HomeDir) '.cache' }
  $dir = Join-Path (Join-Path $root 'officium') $Name
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
    if ($env:OS -eq 'Windows_NT') { [void](New-Item -ItemType Directory -Force -Path $dir) }
    else { [void][System.IO.Directory]::CreateDirectory($dir, [System.IO.UnixFileMode]'UserRead, UserWrite, UserExecute') }
  }
  if (Test-Path -LiteralPath $dir -PathType Container) { return $dir }
  return $null
}
function Get-Api {
  $api = [string]$env:OFFICIUM_API_URL
  if (-not $api) {   # apiUrl in <harness>/config/backlog.json, else production
    $h = $env:HARNESS_DIR
    if (-not $h) { $root = $env:CLAUDE_PROJECT_DIR; if (-not $root) { $root = (git rev-parse --show-toplevel 2>$null); if (-not $root) { $root = (Get-Location).Path } }; $h = Join-Path $root '.harness' }
    $cfg = Join-Path $h 'config/backlog.json'
    if (Test-Path $cfg) { try { $api = [string](Get-Content -Raw $cfg | ConvertFrom-Json).apiUrl } catch { $api = '' } }
  }
  if ($api -notmatch '^https?://[^\s''"\\]+$') { $api = 'https://javadaba.com/api' }
  return $api.TrimEnd('/')
}
function Start-Detached([string[]]$Arguments) {
  $quoted = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"") + $Arguments
  $exe = (Get-Process -Id $PID).Path
  if ($env:OS -eq 'Windows_NT') { return Start-Process -FilePath $exe -ArgumentList $quoted -WindowStyle Hidden -PassThru }
  # Off Windows, Start-Process refuses one file for both streams, so it started nothing (JAVA-760):
  # every stream is a pipe instead, so the hook returns at once and the child outlives it.
  $psi = [System.Diagnostics.ProcessStartInfo]::new($exe)
  foreach ($a in $quoted) { $psi.ArgumentList.Add($a.Trim('"')) }
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  return [System.Diagnostics.Process]::Start($psi)
}
# Start-Process drops an empty argument, which would shift the rest, and Windows PowerShell reads a
# bare '-' as a parameter: an empty string travels as '_', which base64 never produces.
function To-B64([string]$s) { if (-not $s) { return '_' } [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }
function From-B64([string]$s) { if (-not $s -or $s -eq '_') { return '' } [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }

# The model and effort of the transcript's last assistant line: only a `"model":"` or `"effort":"`
# with bare quotes matches, since inside a string their quotes are escaped.
function Get-RunsOn([string]$Transcript) {
  $found = @{}
  if (-not $Transcript -or -not (Test-Path -LiteralPath $Transcript -PathType Leaf)) { return $found }
  $stream = [System.IO.File]::Open($Transcript, 'Open', 'Read', 'ReadWrite')
  try {
    $length = [Math]::Min($stream.Length, 262144)
    [void]$stream.Seek(-$length, 'End')
    $bytes = New-Object byte[] $length
    [void]$stream.Read($bytes, 0, $length)
  } finally { $stream.Close() }
  $text = [Text.Encoding]::UTF8.GetString($bytes)
  foreach ($m in [regex]::Matches($text, '"(model|effort)":"([A-Za-z0-9._-]{1,100})"')) { $found[$m.Groups[1].Value] = $m.Groups[2].Value }
  return $found
}

function Send-Beat([string]$Text, [string]$Transcript) {
  $token = Read-Token
  $machine = $env:OFFICIUM_MACHINE
  if (-not $machine) { $machine = $env:COMPUTERNAME }
  if (-not $machine) { $machine = [System.Net.Dns]::GetHostName() }
  $body = [ordered]@{ machine = ($machine -replace '["\\]', ''); text = $Text }
  $runsOn = Get-RunsOn $Transcript
  if ($runsOn['model']) { $body.model = $runsOn['model'] }
  if ($runsOn['effort']) { $body.effort = $runsOn['effort'].Substring(0, [Math]::Min(20, $runsOn['effort'].Length)) }
  # JAVA-2193: the harness revision, the lock's top-level `snapshot` (in its first lines); nothing without a lock.
  $dir = if ($env:HARNESS_DIR) { $env:HARNESS_DIR } else { Join-Path $(if ($env:CLAUDE_PROJECT_DIR) { $env:CLAUDE_PROJECT_DIR } else { (Get-Location).Path }) '.harness' }
  $lock = Join-Path $dir 'harness.lock.json'
  if (Test-Path -LiteralPath $lock -PathType Leaf) {
    $head = (Get-Content -LiteralPath $lock -TotalCount 8) -join ''
    if ($head -match '"snapshot"\s*:\s*"([0-9a-fA-F]{1,128})"') { $body.harness = $Matches[1] }
  }
  # JAVA-1839: the capability ids this machine reported ready, one per line in <state>/capabilities.ready.
  $readyFile = Join-Path (Get-StateDir 'heartbeat') 'capabilities.ready'
  if (Test-Path -LiteralPath $readyFile) { $body.capabilities = @(Get-Content -LiteralPath $readyFile | ForEach-Object { $_ -replace '[^A-Za-z0-9._-]', '' } | Where-Object { $_ }) }
  # JAVA-1811: the cards this client session lit, read at send time so the ticker carries them too. No file
  # omits the field and the server renews every card of the machine, as before.
  $cardsFile = Join-Path (Get-StateDir 'heartbeat') "$Session.cards"
  if (Test-Path -LiteralPath $cardsFile) { $body.cards = @(Get-Content -LiteralPath $cardsFile | Where-Object { $_ }) }
  # JAVA-2652: retain the unit lease on every action beat while the server selects the eligible child.
  # The response replaces completed or stale child references, including on resume.
  $pick = "$env:AUTOLOOP_PICK" -replace '[^A-Za-z0-9@-]', ''
  if ($pick) {
    if (-not $body.cards) { $body.cards = @($pick) }
    $body.start = $pick
  }
  $json = $body | ConvertTo-Json -Compress
  $answer = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$(Get-Api)/officium/v1/heartbeat" -TimeoutSec 2 `
    -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json; charset=utf-8' `
    -Body ([Text.Encoding]::UTF8.GetBytes($json))
  if ($pick) {
    $resolved = ([string]$answer.Content) | ConvertFrom-Json
    if ($null -ne $resolved.cards) {
      Set-Content -LiteralPath $cardsFile -Value (@($resolved.cards) -join "`n") -NoNewline
    }
  }
  Set-StopOrder ([string]$answer.Content) (Join-Path (Get-StateDir 'heartbeat') "$Session.order")
}

# A spend cap stop (card://JAVA-2157): the first of the answer's `orders` into this session's order file,
# or no file when the answer carries none (a raised cap, a project with the caps off). A failed beat
# answers nothing and leaves the file as it was.
function Set-StopOrder([string]$Answer, [string]$Order) {
  # `"report":true` (a cap is in force for a lit card): officium-usage-midrun may report this session.
  $report = Join-Path (Split-Path $Order) ((Split-Path $Order -Leaf) -replace '\.order$', '.report')
  if ($Answer -like '*"report":true*') { Set-Content -LiteralPath $report -Value '' -NoNewline }
  elseif ($Answer -like '*"cards"*') { Remove-Item -LiteralPath $report -Force -ErrorAction SilentlyContinue }
  $re = '"orders":\[\{"card":"([A-Za-z0-9-]+)","command":"stop","reason":"spend-cap","spent":([0-9.eE+-]+),"cap":([0-9.eE+-]+),"unit":"([a-z-]+)"'
  if ($Answer -match $re) { Set-Content -LiteralPath $Order -Value ('{0} {1} {2} {3}' -f $Matches[1], $Matches[2], $Matches[3], $Matches[4]) }
  elseif ($Answer -like '*"cards"*') { Remove-Item -LiteralPath $Order -Force -ErrorAction SilentlyContinue }
}

# One beat per interval per session: the first process to create this slot's file sends.
function Invoke-Beat([string]$State, [string]$Sess, [string]$Text, [string]$Transcript) {
  $interval = [int]$env:OFFICIUM_HEARTBEAT_INTERVAL
  if ($interval -le 0) { $interval = 10 }
  $slot = [Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() / $interval)
  $mark = Join-Path $State "$Sess.$slot.slot"
  try { ([System.IO.File]::Open($mark, 'CreateNew')).Close() } catch { return }
  Get-ChildItem -LiteralPath $State -Filter "$Sess.*.slot" | Where-Object { $_.FullName -ne $mark } | Remove-Item -Force
  if ($env:OFFICIUM_HEARTBEAT_SYNC -eq '1') { Send-Beat $Text $Transcript }
  else { [void](Start-Detached @('send', $Sess, (To-B64 $Text), (To-B64 $Transcript))) }
}

if ($Mode -eq 'send') { Send-Beat (From-B64 $Arg1) (From-B64 $Arg2); exit 0 }

$state = Get-StateDir 'heartbeat'
if (-not $state) { exit 0 }

if ($Mode -eq 'tick') {
  $call = $Arg1; $text = From-B64 $Arg2; $transcript = From-B64 $Arg3
  $ticker = Join-Path $state "$Session.$call.tick"
  $tick = [int]$env:OFFICIUM_HEARTBEAT_TICK
  if ($tick -le 0) { $tick = 30 }
  $bgMax = [int]$env:OFFICIUM_HEARTBEAT_BG_MAX
  if ($bgMax -le 0) { $bgMax = 7200 }
  $max = 660
  $started = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  while (Test-Path -LiteralPath $ticker) {
    Start-Sleep -Seconds $tick
    if (-not (Test-Path -LiteralPath $ticker)) { break }
    # The client process that started this call is gone (a recycled or killed session never runs a postTool): stop.
    if ($env:CLAUDE_PID -match '^[0-9]+$' -and -not (Get-Process -Id ([int]$env:CLAUDE_PID) -ErrorAction SilentlyContinue)) { break }
    # A second line is the task id officium-heartbeat-done wrote when the call went to the background.
    $lines = @(Get-Content -LiteralPath $ticker)
    if ($lines.Count -ge 2 -and $lines[1]) { $max = $bgMax }
    $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $started
    if ($elapsed -ge $max) { break }
    Invoke-Beat $state $Session ('{0}, {1}m{2}s' -f $text, [Math]::Floor($elapsed / 60), ($elapsed % 60)) $transcript
  }
  Remove-Item -LiteralPath $ticker -Force
  exit 0
}

$raw = ''
$payload = $null
try { $raw = [Console]::In.ReadToEnd(); $payload = $raw | ConvertFrom-Json } catch { }
if (-not $payload) { exit 0 }
$session = ([string]$payload.session_id) -replace '[^A-Za-z0-9_-]', ''
if (-not $session) { $session = 'none' }

$token = Read-Token
if (-not $token) {
  # The marker officium-usage checks too, so a session hears it once, from whichever hook runs first.
  try {
    ([System.IO.File]::Open((Join-Path $state "$session.notoken"), 'CreateNew')).Close()
    Write-Output '{"systemMessage":"Officium heartbeat is installed but has no token: the card can lapse and no time gets reported. Create one in Officium (Connect an agent) and save it to ~/.config/officium/heartbeat-token, or set OFFICIUM_HEARTBEAT_TOKEN."}'
  } catch { }
  exit 0
}

$tool = [string]$payload.tool_name
if (-not $tool) { exit 0 }

# A spend cap stop: the order file send wrote. Officium's own calls pass, so the agent can still say
# where it stopped; a raise lifts the stop on the next beat, which removes the file.
$orderFile = Join-Path $state "$session.order"
if ((Test-Path -LiteralPath $orderFile) -and -not $tool.StartsWith('mcp__officium__')) {
  $o = (Get-Content -LiteralPath $orderFile -TotalCount 1) -split ' '
  [Console]::Error.WriteLine(('Spend cap reached on {0}: {1} of {2} ({3}). Stop now: leave the work as it is, do not start another tool call, and end the turn. The card asks its person (raise, replan or reject); the loop resumes it after a raise.' -f $o[0], $o[1], $o[2], $o[3]))
  $proj = $env:CLAUDE_PROJECT_DIR
  if ($proj -and (Test-Path -LiteralPath (Join-Path $proj '.claude'))) { New-Item -ItemType File -Force -Path (Join-Path $proj '.claude/autoloop.held') | Out-Null }
  exit 2
}
if ($tool.StartsWith('mcp__officium__') -and $tool -ne 'mcp__officium__discover') {
  # An Officium call: its own MCP write already renews the card, and it says which cards THIS client
  # session works (JAVA-1811). The file's existence means "this client speaks Officium's MCP".
  $cardsFile = Join-Path $state "$session.cards"
  function Get-Field([string]$Name) { if ($raw -match ('"' + $Name + '"\s*:\s*"((?:[^"\\]|\\.)*)"')) { return $Matches[1] } return '' }
  # Two shapes (JAVA-1850): `query` carries the key in `operation`; the `tools` and `core` surfaces name
  # the tool after the key (`cards_move` for `cards.move`).
  if ($tool -eq 'mcp__officium__query') { $op = Get-Field 'operation' } else { $op = ([regex]'_').Replace($tool.Substring(15), '.', 1) }
  $card = (Get-Field 'cardId'); if (-not $card) { $card = Get-Field 'key' }
  $card = $card -replace '[^A-Za-z0-9-]', ''
  if (-not (Test-Path -LiteralPath $cardsFile)) { Set-Content -LiteralPath $cardsFile -Value '' -NoNewline }
  if ($card) {
    $add = switch ($op) {
      'cards.reportStatus' { $true }
      'cards.setActivelyWorking' { $raw -match '"activelyWorking"\s*:\s*true' }
      'cards.move' { $raw -match '"status"\s*:\s*"doing"' }
      'cards.setRunState' { $raw -match '"(runState|state)"\s*:\s*"running"' }
      'cards.setCheckpoint' { if ($raw -match '"state"\s*:\s*"in_progress"') { $true } else { $null } }
      default { $null }
    }
    if ($null -ne $add) {
      $kept = @(Get-Content -LiteralPath $cardsFile | Where-Object { $_ -and $_ -ne $card })
      if ($add) { $kept += $card }
      Set-Content -LiteralPath $cardsFile -Value ($kept -join "`n") -NoNewline
    }
  }
  exit 0
}
if ($tool.StartsWith('mcp__officium__')) { exit 0 }
$inputs = $payload.tool_input
$description = [string]$inputs.description
$file = [string]$inputs.file_path
if (-not $file) { $file = [string]$inputs.notebook_path }
$file = ($file -split '[/\\]')[-1]
$shell = @('Bash', 'PowerShell', 'shell', 'exec_command') -contains $tool
switch -Regex ($tool) {
  '^(Bash|PowerShell|shell|exec_command)$' { $text = if ($description) { $description } else { 'Running a command' }; break }
  '^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$' { $text = if ($file) { "Editing $file" } else { 'Editing files' }; break }
  '^Read$' { $text = "Reading $file"; break }
  '^(Grep|Glob)$' { $text = 'Searching the code'; break }
  '^(Agent|Task)$' { $text = if ($description) { "Delegating: $description" } else { 'Delegating: a subtask' }; break }
  '^(WebFetch|WebSearch)$' { $text = 'Researching on the web'; break }
  default { $text = "Using $tool" }
}
if ($text.Length -gt 200) { $text = $text.Substring(0, 200) }
$transcript = [string]$payload.transcript_path

Invoke-Beat $state $session $text $transcript

$call = ([string]$payload.tool_use_id) -replace '[^A-Za-z0-9_-]', ''
if (-not $shell -or -not $call) { exit 0 }
$ticker = Join-Path $state "$session.$call.tick"
Set-Content -LiteralPath $ticker -Value '' -NoNewline
$child = Start-Detached @('tick', $session, $call, (To-B64 $text), (To-B64 $transcript))
if ($child) { Set-Content -LiteralPath $ticker -Value $child.Id }
exit 0
