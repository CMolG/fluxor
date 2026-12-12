# postTool -- the PowerShell twin of officium-micro-sweep.sh (JAVA-2613): in a loop session launched with
# AUTOLOOP_MICRO_SWEEP, after a completed `cards.setCheckpoint`, the autoloop skill's micro-sweep.mjs may close the
# session at this checkpoint boundary so the supervisor restarts the sweep on its claim. It fails open.

$ErrorActionPreference = 'SilentlyContinue'
if (-not $env:AUTOLOOP_MICRO_SWEEP) { exit 0 }
$raw = ''
try { $raw = [Console]::In.ReadToEnd() } catch { exit 0 }
if ($raw -notmatch 'cards[._]setCheckpoint') { exit 0 }
if ($raw -notmatch '"state"\s*:\s*"completed"') { exit 0 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { exit 0 }

$hook = Join-Path $PSScriptRoot '../skills/autoloop/scripts/micro-sweep.mjs'
if (-not (Test-Path -LiteralPath $hook)) { exit 0 }
$raw | node $hook
exit 0
