# Stop -- the PowerShell twin of officium-usage.sh (card://JAVA-1736): the Officium session report.
# Runs the backlog skill's officium-usage.mjs (..\skills\backlog\scripts), which posts the session's
# tracks: counts, models and times, never a prompt, a reply or a tool's input or output. Needs a token
# (OFFICIUM_HEARTBEAT_TOKEN or ~/.config/officium/heartbeat-token) and node; says so once per session
# when the token is missing. Never blocks stopping: whatever happens, it exits 0.

$ErrorActionPreference = 'SilentlyContinue'
$raw = ''
try { $raw = [Console]::In.ReadToEnd() } catch { }
$homeDir = if ($env:HOME) { $env:HOME } else { $HOME }

$token = $env:OFFICIUM_HEARTBEAT_TOKEN
if (-not $token) {
  $file = $env:OFFICIUM_HEARTBEAT_TOKEN_FILE
  if (-not $file) { $file = Join-Path $homeDir '.config/officium/heartbeat-token' }
  if (Test-Path -LiteralPath $file) { $token = (Get-Content -LiteralPath $file -TotalCount 1) }
}
$token = ([string]$token).Trim()
if (-not $token) {
  $session = ''
  try { $session = ([string](($raw | ConvertFrom-Json).session_id)) -replace '[^A-Za-z0-9_-]', '' } catch { }
  if (-not $session) { $session = 'none' }
  $root = $env:XDG_RUNTIME_DIR
  if (-not $root) { $root = Join-Path $homeDir '.cache' }
  $state = Join-Path $root 'officium/heartbeat'
  New-Item -ItemType Directory -Force -Path $state | Out-Null
  try {
    ([System.IO.File]::Open((Join-Path $state "$session.notoken"), 'CreateNew')).Close()
    Write-Output '{"systemMessage":"Officium session report has no token: the time and tokens of this session are not reported. Create one in Officium (Connect an agent) and save it to ~/.config/officium/heartbeat-token, or set OFFICIUM_HEARTBEAT_TOKEN."}'
  } catch { }
  exit 0
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { exit 0 }

$machine = $env:OFFICIUM_MACHINE
if (-not $machine) { $machine = $env:COMPUTERNAME }
if (-not $machine) { $machine = [System.Net.Dns]::GetHostName() }
$env:OFFICIUM_USAGE_TOKEN = $token
$env:OFFICIUM_MACHINE = $machine
$raw | node (Join-Path $PSScriptRoot '../skills/backlog/scripts/officium-usage.mjs') *> $null
exit 0
