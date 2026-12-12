// The one optional elevated piece: a task that kills a hung wslservice and restarts WSLService, which
// `wsl --shutdown` cannot do when the service itself hangs (2026-11-14). `watch.mjs elevate` asks for
// it once through Windows' own consent dialog (UAC); nobody opens an administrator shell.
//
// What runs elevated is fixed here, never read from a user-writable file: the reset script and the
// task XML travel inside the encoded command, are written to %ProgramFiles%\autoloop-watcher\<slug>
// (its ACL reset to administrators and SYSTEM, read-only for users), and the task runs that copy with
// no arguments. Group names are SIDs, so a Windows in another language reads them the same.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { taskNames, taskXml } from './install.mjs';

// replaced by the elevated script with the directory it created, so the task runs exactly that copy
const DIR = '__AUTOLOOP_WATCHER_DIR__';
const b64 = (buf) => Buffer.from(buf).toString('base64');
const psLit = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The PowerShell that runs elevated: write the fixed script and task, lock the directory, register. */
export function elevatedScript({ slug, resetScript, systemPowershell }) {
  const names = taskNames(slug);
  // the known folder, not $env:ProgramFiles: a user's environment must not choose where admin code lands
  const dirExpr = `(Join-Path ([Environment]::GetFolderPath('ProgramFiles')) ${psLit(`autoloop-watcher\\${slug}`)})`;
  const xml = taskXml({ command: systemPowershell, args: `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${DIR}\\reset-wsl.ps1"`, elevated: true, atLogon: false });
  return [
    "$ErrorActionPreference = 'Stop'",
    `$dir = ${dirExpr}`,
    'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
    // administrators and SYSTEM full control, users read and execute only, nothing inherited
    "& icacls.exe $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null",
    // an earlier admin install left the whole watcher here and its own watch task: the watcher now runs per user
    "foreach ($old in 'lib','watch.mjs','config.json','installed.sha256','watch.task.xml') { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $dir $old) }",
    `& schtasks.exe /Delete /F /TN ${psLit(names.legacyWatch)} 2>$null | Out-Null`,
    `[IO.File]::WriteAllBytes((Join-Path $dir 'reset-wsl.ps1'), [Convert]::FromBase64String('${b64(resetScript)}'))`,
    `$xml = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(Buffer.from(xml, 'utf8'))}')).Replace('${DIR}', $dir)`,
    "[IO.File]::WriteAllText((Join-Path $dir 'reset.task.xml'), $xml, [Text.Encoding]::Unicode)",
    `& schtasks.exe /Create /F /TN ${psLit(names.reset)} /XML (Join-Path $dir 'reset.task.xml') | Out-Null`,
    'exit $LASTEXITCODE',
  ].join('\n');
}

/** PowerShell's -EncodedCommand: the script as base64 of its UTF-16LE bytes. */
export const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * The non-elevated command that raises the consent dialog and waits for the elevated script.
 * Declining the dialog makes Start-Process throw, so the command exits non-zero.
 */
export function consentCommand({ slug, sourceDir, systemPowershell }) {
  const resetScript = readFileSync(join(sourceDir, 'lib', 'watcher', 'reset-wsl.ps1'));
  const encoded = encode(elevatedScript({ slug, resetScript, systemPowershell }));
  const inner = [
    `$p = Start-Process -FilePath ${psLit(systemPowershell)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
    `-ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'`,
    '; exit $p.ExitCode',
  ].join(' ');
  return { exe: systemPowershell, args: ['-NoProfile', '-NonInteractive', '-Command', inner] };
}
