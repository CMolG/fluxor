# preTool (edit tools) -- the PowerShell twin of officium-protected-paths.sh: warns, never blocks, when an agent is
# about to edit a path the project's Officium protected-paths list covers (card://JAVA-2159). It reads the list the
# server publishes (each glob already compiled to an anchored regex), caches it per machine for
# OFFICIUM_PROTECTED_PATHS_TTL seconds (default 300) as `regex<TAB>reason` lines, tests the one path and prints a
# PreToolUse additionalContext line. Off, no token, no network, no list: silent, exit 0.

$ErrorActionPreference = 'SilentlyContinue'

$payload = $null
try { $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { exit 0 }
if ([string]$payload.tool_name -notin 'Edit', 'Write', 'MultiEdit', 'NotebookEdit') { exit 0 }
$file = [string]$payload.tool_input.file_path
if (-not $file) { $file = [string]$payload.tool_input.notebook_path }
if (-not $file) { exit 0 }
$file = $file.Replace('\', '/')

$root = [string]$env:CLAUDE_PROJECT_DIR
if (-not $root) {
  $cwd = [string]$payload.cwd
  if (-not $cwd) { $cwd = (Get-Location).Path }
  $root = [string](git -C $cwd rev-parse --show-toplevel 2>$null)
}
$root = $root.Replace('\', '/').TrimEnd('/')
if (-not $root) { exit 0 }
if (-not $file.StartsWith("$root/", [System.StringComparison]::OrdinalIgnoreCase)) { exit 0 }
$rel = $file.Substring($root.Length + 1)

$harness = [string]$env:HARNESS_DIR
if (-not $harness) { $harness = '.harness' }
if (-not [System.IO.Path]::IsPathRooted($harness)) { $harness = Join-Path $root $harness }
$config = Join-Path $harness 'config/backlog.json'
if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { exit 0 }
try { $cfg = Get-Content -LiteralPath $config -Raw | ConvertFrom-Json } catch { exit 0 }
$project = [string]$cfg.project.id
if ($project -notmatch '^[0-9A-Fa-f-]{36}$') { exit 0 }

$token = [string]$env:OFFICIUM_HEARTBEAT_TOKEN
if (-not $token) {
  $tf = [string]$env:OFFICIUM_HEARTBEAT_TOKEN_FILE
  if (-not $tf) { $tf = Join-Path $HOME '.config/officium/heartbeat-token' }
  if (Test-Path -LiteralPath $tf -PathType Leaf) { $token = [string](Get-Content -LiteralPath $tf -TotalCount 1) }
}
$token = $token -replace '\s', ''
if (-not $token) { exit 0 }

$api = [string]$env:OFFICIUM_API_URL
if (-not $api) { $api = [string]$cfg.apiUrl }
if ($api -notmatch '^https?://[^\s"''\\]+$') { $api = 'https://javadaba.com/api' }

$base = if ($env:XDG_CACHE_HOME) { $env:XDG_CACHE_HOME } else { Join-Path $HOME '.cache' }
$cacheDir = Join-Path $base 'officium'
$cache = Join-Path $cacheDir "protected-paths-$project"
$ttl = 300
if ($env:OFFICIUM_PROTECTED_PATHS_TTL -match '^\d+$') { $ttl = [int]$env:OFFICIUM_PROTECTED_PATHS_TTL }
$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$fresh = $false
if (Test-Path -LiteralPath $cache -PathType Leaf) {
  $stamp = [string](Get-Content -LiteralPath $cache -TotalCount 1)
  if ($stamp -match '^#(\d+)$' -and ($now - [long]$Matches[1]) -lt $ttl) { $fresh = $true }
}

if (-not $fresh) {
  $answer = $null
  try {
    $answer = Invoke-RestMethod -Uri "$($api.TrimEnd('/'))/officium/v1/projects/$project/protected-paths" `
      -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 3
  } catch { }
  if ($null -ne $answer -and $null -ne $answer.entries) {
    $lines = @("#$now")
    if ($answer.enabled -eq $true) {
      foreach ($e in @($answer.entries)) {
        $lines += ('{0}{1}{2}' -f [string]$e.regex, "`t", ([string]$e.reason).Replace("`t", ' '))
      }
    }
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    [System.IO.File]::WriteAllText($cache, ($lines -join "`n") + "`n")
  } elseif (-not (Test-Path -LiteralPath $cache -PathType Leaf)) { exit 0 }
}
if (-not (Test-Path -LiteralPath $cache -PathType Leaf)) { exit 0 }

foreach ($line in [System.IO.File]::ReadLines($cache)) {
  if (-not $line -or $line.StartsWith('#')) { continue }
  $cut = $line.IndexOf("`t")
  if ($cut -lt 1) { continue }
  if ($rel -cmatch $line.Substring(0, $cut)) {
    $reason = $line.Substring($cut + 1)
    $msg = "officium-protected-paths: $rel is on this project's protected paths ($reason). The integration will hold the card for a person to allow it or send it back; say so on the card, and keep the change as small as it can be."
    @{ hookSpecificOutput = @{ hookEventName = 'PreToolUse'; additionalContext = $msg } } | ConvertTo-Json -Compress
    exit 0
  }
}
exit 0
