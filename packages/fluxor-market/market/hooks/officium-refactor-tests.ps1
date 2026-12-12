# preTool (every tool) -- the PowerShell twin of officium-refactor-tests.sh: refuses an agent's move
# of a `refactor` Officium card to review while the card's commits change a test that existed
# before the card.
#
# It acts only on `cards.move` to `review` or `cards.setCheckpoint` `completed` through `mcp__<mcpServer>__query` (the server name from
# <harness>/config/backlog.json, default officium). The card comes from the call's params
# (`cardKey`, `key` or `cardId`); <harness>/skills/backlog/scripts/refactor_tests.py check reads its
# category and key from the session's transcript and its commits from git. With a changed test left,
# exit 2 with each file and the fix on stderr. Nothing leaves the machine. It fails open: no
# project, no config, no script, no python, no card, or an answer it cannot read, and the move goes
# through without a word.

$ErrorActionPreference = 'SilentlyContinue'

$payload = $null
try { $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { exit 0 }
$tool = [string]$payload.tool_name
if ($tool -notlike 'mcp__*__query') { exit 0 }
$toolInput = $payload.tool_input
$params = $toolInput.params
# A card reaches review by cards.move to review or, in an epic sweep (which never calls
# cards.move), by cards.setCheckpoint with state completed.
switch ([string]$toolInput.operation) {
  'cards.move' { if ([string]$params.status -ne 'review') { exit 0 } }
  'cards.setCheckpoint' { if ([string]$params.state -ne 'completed') { exit 0 } }
  default { exit 0 }
}

$root = [string]$env:CLAUDE_PROJECT_DIR
if (-not $root) {
  $cwd = [string]$payload.cwd
  if (-not $cwd) { $cwd = (Get-Location).Path }
  $root = [string](git -C $cwd rev-parse --show-toplevel 2>$null)
}
if (-not $root -or -not (Test-Path -LiteralPath $root -PathType Container)) { exit 0 }
$harness = [string]$env:HARNESS_DIR
if (-not $harness) { $harness = '.harness' }
if (-not [System.IO.Path]::IsPathRooted($harness)) { $harness = Join-Path $root $harness }
$config = Join-Path $harness 'config/backlog.json'
$script = Join-Path $harness 'skills/backlog/scripts/refactor_tests.py'
if (-not (Test-Path -LiteralPath $config -PathType Leaf) -or -not (Test-Path -LiteralPath $script -PathType Leaf)) { exit 0 }

$server = 'officium'
try {
  $named = [string](Get-Content -LiteralPath $config -Raw | ConvertFrom-Json).mcpServer
  if ($named -match '^[A-Za-z0-9_.-]+$') { $server = $named }
} catch { }
if ($tool -ne "mcp__${server}__query") { exit 0 }

$card = ''
foreach ($candidate in @([string]$params.cardKey, [string]$params.key, [string]$params.cardId)) {
  if ($candidate -cmatch '^([A-Z][A-Z0-9]*-[0-9]+|[0-9A-Fa-f-]{8,64})$') { $card = $candidate; break }
}
if (-not $card) { exit 0 }
$transcript = [string]$payload.transcript_path
if (-not $transcript -or -not (Test-Path -LiteralPath $transcript -PathType Leaf)) { exit 0 }

# python3 first; on Windows it is often the Store's placeholder, which fails, so then python.
$py = $null
foreach ($candidate in 'python3', 'python') {
  if (Get-Command $candidate -CommandType Application) {
    & $candidate -c pass *> $null
    if ($LASTEXITCODE -eq 0) { $py = $candidate; break }
  }
}
if (-not $py) { exit 0 }

$env:CLAUDE_PROJECT_DIR = $root
Push-Location -LiteralPath $root
$message = (& $py $script check --card $card --transcript $transcript --hook 2>$null) -join "`n"
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 2) { exit 0 }
[Console]::Error.WriteLine($message)
exit 2
