# preTool -- the PowerShell twin of officium-integration-gate.sh (JAVA-2605): an agent's move of an Officium card
# into Review (`cards.move {status: review}` or `cards.setCheckpoint {state: completed}`) first merges the checkpoint
# commit with the freshly fetched control branch and runs the project's checks on the merged tree; a conflict or a
# red check is refused (exit 2). The work is the backlog skill's officium-integration-gate.mjs. It fails open.

$ErrorActionPreference = 'SilentlyContinue'
$raw = ''
try { $raw = [Console]::In.ReadToEnd() } catch { exit 0 }
if ($raw -notmatch 'cards[._](move|setCheckpoint)') { exit 0 }
if (($raw -notmatch '"status"\s*:\s*"review"') -and ($raw -notmatch '"state"\s*:\s*"completed"')) { exit 0 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { exit 0 }

$gate = Join-Path $PSScriptRoot '../skills/backlog/scripts/officium-integration-gate.mjs'
if (-not (Test-Path -LiteralPath $gate)) { exit 0 }
$raw | node $gate
if ($LASTEXITCODE -eq 2) { exit 2 }
exit 0
