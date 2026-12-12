# The only elevated piece of the autoloop watcher. It takes no arguments and reads no config: it lives in
# an admin-only directory, and what it does is fixed. WSL's service hung and `wsl --shutdown` could not
# stop it, so kill the service process and start the service again. It never reboots Windows.
$ErrorActionPreference = 'Continue'
Get-Process -Name wslservice -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
& "$env:SystemRoot\System32\taskkill.exe" /F /IM wslservice.exe 2>$null | Out-Null
Restart-Service -Name WSLService -Force
