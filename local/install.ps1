# Installs Officium Local and Fluxor Local together (Windows PowerShell). Downloads the compose
# file and the setup tool from one release, then runs `setup`, which lists every write and asks
# once before making any.
# Usage: irm https://github.com/CMolG/<repo>/releases/latest/download/install.ps1 | iex
$ErrorActionPreference = 'Stop'

$Repo = if ($env:JAVADABA_LOCAL_REPO) { $env:JAVADABA_LOCAL_REPO } else { 'CMolG/officium' }
$Base = if ($env:JAVADABA_LOCAL_BASE) { $env:JAVADABA_LOCAL_BASE } else { "https://github.com/$Repo/releases/latest/download" }
$Dir = if ($env:JAVADABA_LOCAL_DIR) { $env:JAVADABA_LOCAL_DIR } else { Join-Path $HOME '.javadaba-local' }

function Fail($message) { Write-Error "install: $message"; exit 1 }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail 'Docker is missing. Install Docker Desktop (winget install Docker.DockerDesktop), then run this again.' }
$py = $null
foreach ($candidate in @(@('py', '-3'), @('python'))) {
  $exe = $candidate[0]
  if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
  $extra = @($candidate | Select-Object -Skip 1)
  & $exe @extra -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>$null
  if ($LASTEXITCODE -eq 0) { $py = $candidate; break }
}
if (-not $py) { Fail 'Python 3.9 or newer is missing (the Store alias does not count). Install it with: winget install Python.Python.3.12' }

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Write-Host "install: downloading into $Dir (nothing outside it changes until setup asks)"
Invoke-WebRequest "$Base/docker-compose.yml" -OutFile (Join-Path $Dir 'docker-compose.yml')
Invoke-WebRequest "$Base/javadaba-local.pyz" -OutFile (Join-Path $Dir 'javadaba-local.pyz')
$extra = @($py | Select-Object -Skip 1)
& $py[0] @extra (Join-Path $Dir 'javadaba-local.pyz') setup --dir $Dir
exit $LASTEXITCODE
