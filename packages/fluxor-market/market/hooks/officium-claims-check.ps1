# Only loop reports pay the cost of the verifier. Its digest is part of this hook approval.
if (-not $env:AUTOLOOP_SLOT) { exit 0 }
$raw = [Console]::In.ReadToEnd()
if ($raw -notmatch 'cards[._](comment|setCheckpoint|move)') { exit 0 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if (($raw -match 'Checks run:' -and $raw -match '\|\s*pass') -or ($raw -match 'cards[._]move' -and $raw -match '"status"\s*:\s*"review"')) {
    [Console]::Error.WriteLine('Node.js is required to verify a passing report.')
    exit 2
  }
  exit 0
}
$check = Join-Path $PSScriptRoot '../skills/backlog/scripts/officium-claims-check.mjs'
$utf8 = [System.Text.UTF8Encoding]::new($false)
$bytes = $null
if (Test-Path -LiteralPath $check -PathType Leaf) {
  $bytes = $utf8.GetBytes([IO.File]::ReadAllText($check).Replace([Environment]::NewLine, [string][char]10))
}
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = if ($null -ne $bytes) { ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() } }
finally { $sha.Dispose() }
if ($digest -ne 'a17584c34e68663364217c178a261f118cc4e2fb27d0aa11cf8cb927d530ff2e') {
  if (($raw -match 'Checks run:' -and $raw -match '\|\s*pass') -or ($raw -match 'cards[._]move' -and $raw -match '"status"\s*:\s*"review"')) {
    [Console]::Error.WriteLine('The verified claims checker is missing or outdated. Update the backlog skill and retry this report.')
    exit 2
  }
  exit 0
}
$OutputEncoding = $utf8
$module = 'data:text/javascript;base64,' + [Convert]::ToBase64String($bytes)
$raw | node -e 'import(process.argv[1]).then(m=>m.runHook()).catch(()=>process.exitCode=2)' $module
exit $LASTEXITCODE
