# PostToolUse -- the PowerShell twin of officium-usage-midrun.sh (JAVA-2157): the Officium session report,
# at every completed checkpoint (JAVA-2603), and mid-run while the heartbeat's last answer wrote `<session>.report`
# (a cap is in force for a card this session lit), at most once per OFFICIUM_USAGE_INTERVAL (60 s) per session. Runs the backlog skill's officium-usage.mjs (../skills/backlog/scripts) beside
# this script with the payload on stdin. Never blocks a tool: whatever happens, it exits 0.

$ErrorActionPreference = 'SilentlyContinue'
$raw = ''
$payload = $null
try { $raw = [Console]::In.ReadToEnd(); $payload = $raw | ConvertFrom-Json } catch { }
if (-not $payload) { exit 0 }
$session = ([string]$payload.session_id) -replace '[^A-Za-z0-9_-]', ''
if (-not $session) { $session = 'none' }

$root = $env:XDG_RUNTIME_DIR
if (-not $root) { $root = Join-Path $(if ($env:HOME) { $env:HOME } else { $HOME }) '.cache' }
$state = Join-Path $root 'officium/heartbeat'
# A completed checkpoint is reported at once, cap or no cap (JAVA-2603): the report is sequenced and cumulative.
$checkpoint = ($raw -match 'cards[._]setCheckpoint') -and ($raw -match '"state"\s*:\s*"completed"')
if (-not $checkpoint -and -not (Test-Path -LiteralPath (Join-Path $state "$session.report"))) { exit 0 }

if (-not $checkpoint) {
  $interval = [int]$env:OFFICIUM_USAGE_INTERVAL
  if ($interval -le 0) { $interval = 60 }
  $slot = [Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() / $interval)
  $mark = Join-Path $state "$session.$slot.usage"
  try { ([System.IO.File]::Open($mark, 'CreateNew')).Close() } catch { exit 0 }
  Get-ChildItem -LiteralPath $state -Filter "$session.*.usage" | Where-Object { $_.FullName -ne $mark } | Remove-Item -Force
}

$token = $env:OFFICIUM_HEARTBEAT_TOKEN
if (-not $token) {
  $file = $env:OFFICIUM_HEARTBEAT_TOKEN_FILE
  if (-not $file) { $file = Join-Path $(if ($env:HOME) { $env:HOME } else { $HOME }) '.config/officium/heartbeat-token' }
  if (Test-Path -LiteralPath $file) { $token = (Get-Content -LiteralPath $file -TotalCount 1) }
}
$token = ([string]$token).Trim()
if (-not $token -or -not (Get-Command node -ErrorAction SilentlyContinue)) { exit 0 }

$machine = $env:OFFICIUM_MACHINE
if (-not $machine) { $machine = $env:COMPUTERNAME }
if (-not $machine) { $machine = [System.Net.Dns]::GetHostName() }
$env:OFFICIUM_USAGE_TOKEN = $token
$env:OFFICIUM_MACHINE = $machine
$raw | node (Join-Path $PSScriptRoot '../skills/backlog/scripts/officium-usage.mjs') *> $null
exit 0
