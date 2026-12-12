#!/usr/bin/env node
// The autoloop's machine watcher: an algorithmic daemon (no model) that detects a hung WSL and similar
// environment faults and repairs them one rung at a time. It runs natively on Windows, as the user, from
// a copy under %LOCALAPPDATA%, never from the tree (the \\wsl.localhost share hangs together with WSL).
// Nothing here needs an administrator; `elevate` is the one optional step that asks Windows for consent.
//
//   watch.mjs ensure [--tree <dir>]    install or update for this user when needed (`autoloop.mjs start` calls it)
//   watch.mjs install [--tree <dir>]   the same, unconditionally
//   watch.mjs elevate [--tree <dir>]   once, optional: Windows' consent dialog registers the WSL service reset
//   watch.mjs uninstall [--tree <dir>] remove this user's task and copy
//   watch.mjs status [--tree <dir>]    installed, task registered, copy current, service reset available
//   watch.mjs run --config <file>      the daemon: one cycle per pollSeconds
//   watch.mjs once --config <file>     one cycle, for a test or a look
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cycle, newMem } from './lib/watcher/cycle.mjs';
import { deriveConfig, slugOf } from './lib/watcher/derive.mjs';
import { consentCommand } from './lib/watcher/elevate.mjs';
import { ensure, install, installedStatus, taskNames, uninstall } from './lib/watcher/install.mjs';
import { WATCHER_VERSION } from './lib/watcher/version.mjs';
import { initial } from './lib/watcher/ladder.mjs';
import { heartbeatToken } from './lib/watcher/notify.mjs';
import { run } from './lib/watcher/runner.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const dataRoot = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share');
const dataDir = join(dataRoot, 'autoloop-watcher');
const systemPowershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const LOOP_CLI = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[\w./-]+\.mjs$/;

function checkConfig(c) {
  const w = c.watcher ?? c;
  if (!w.tree || !w.distro || !w.repo) throw new Error('watcher config needs tree, distro and repo');
  if (w.docker !== undefined && !['wsl', 'windows'].includes(w.docker)) throw new Error('watcher config: docker is "wsl" or "windows"');
  if (w.loopCli !== undefined && !LOOP_CLI.test(w.loopCli)) throw new Error('watcher config: loopCli is a relative .mjs path');
  if (w.resetTask !== undefined && w.resetTask !== taskNames(slugOf(w.tree)).reset) throw new Error('watcher config: resetTask is not this tree\'s reset task');
  return { ...w, slug: slugOf(w.tree) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A log of JSON lines, rotated at 5 MB keeping 3 files. */
function logger(file) {
  mkdirSync(dirname(file), { recursive: true });
  let cycleNo = 0;
  return (event) => {
    if (event.probe === 'cycle') cycleNo += 1;
    try {
      if (existsSync(file) && statSync(file).size > 5_000_000) {
        for (let i = 2; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
        renameSync(file, `${file}.1`);
      }
      appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), cycle: cycleNo, ...event }) + '\n');
    } catch {
      /* the log is best effort: a full disk must not stop the repair */
    }
  };
}

function context(cfg) {
  // `pidCheck` is how the allowlist knows a pid is the supervisor's: only the snapshot's own pid, and only a node.exe naming `supervise`
  const pidCheck = (pid) => {
    const q = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', q], { encoding: 'utf8', timeout: 15_000 });
    return /node/i.test(r.stdout ?? '') && /supervis/i.test(r.stdout ?? '');
  };
  const runCfg = { ...cfg, pidCheck };
  return {
    cfg: runCfg,
    exec: (c, ms) => run(c, { cfg: runCfg, timeoutMs: ms }),
    sleep,
    now: () => Date.now(),
    log: logger(join(dataDir, 'watcher.log')),
    snapshotPath: join(dataDir, 'snapshot.json'),
    platform: process.platform,
    token: heartbeatToken(),
    fetchFn: fetch,
  };
}

const schtasks = (args) => {
  const r = spawnSync('schtasks.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return { ok: r.status === 0, out: `${r.stderr || ''}${r.stdout || ''}`.trim() };
};

function machineDeps(tree) {
  const derived = deriveConfig({ tree });
  if (derived.error) return { error: derived.error };
  const config = checkConfig(derived.config);
  delete config.slug;
  const user = process.env.USERNAME ? `${process.env.USERDOMAIN || process.env.COMPUTERNAME || '.'}\\${process.env.USERNAME}` : null;
  return { sourceDir: here, dataRoot, slug: slugOf(tree), config, node: process.execPath, user, schtasks };
}

const say = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2));

async function main() {
  if (cmd === 'run' || cmd === 'once') {
    const cfg = checkConfig(JSON.parse(readFileSync(resolve(opt('--config') ?? join(here, 'config.json')), 'utf8')));
    const ctx = context(cfg);
    const mem = newMem(initial);
    do {
      try {
        await cycle(mem, ctx);
      } catch (e) {
        ctx.log({ error: String(e.message).slice(0, 300) });
      }
      if (cmd === 'run') await sleep((cfg.pollSeconds ?? 60) * 1000);
    } while (cmd === 'run');
    return;
  }
  if (!['ensure', 'install', 'elevate', 'uninstall', 'status'].includes(cmd)) {
    say('usage: watch.mjs ensure|install|elevate|uninstall|status|run|once (see the file header)');
    process.exitCode = 2;
    return;
  }
  if (process.platform !== 'win32') {
    say('watcher: it installs on Windows, for a project in WSL; nothing to do on this machine');
    return;
  }
  const tree = resolve(opt('--tree') ?? process.cwd());
  const deps = machineDeps(tree);
  if (deps.error) {
    say(`watcher: ${deps.error}; nothing installed`);
    return;
  }
  const resetHint = `the WSL service reset is off: run \`node "${join(here, 'watch.mjs')}" elevate --tree "${tree}"\` once to allow it (Windows asks you to confirm)`;
  if (cmd === 'ensure') {
    const out = ensure(deps);
    if (out.guardedBy) {
      say(`watcher: ${out.guardedBy} already guards this machine and every autoloop on it, this one included; nothing installed`);
      return;
    }
    if (out.kept) {
      say(`watcher: kept ${out.installedVersion} (this copy carries ${WATCHER_VERSION})`);
      return;
    }
    say(`watcher: ${out.changed ? `installed for this user (${out.target}), task ${taskNames(deps.slug).watch} ${out.started ? 'running' : 'registered, starts at next logon'}` : 'up to date'}${out.resetTask ? '' : `; ${resetHint}`}`);
  } else if (cmd === 'install') {
    const out = install(deps);
    say(`installed: ${out.target}\ntask: ${out.task} (${out.started ? 'running' : 'starts at next logon'})\n${out.resetTask ? `service reset: ${out.resetTask}` : resetHint}`);
  } else if (cmd === 'elevate') {
    const c = consentCommand({ slug: deps.slug, sourceDir: here, systemPowershell });
    const r = spawnSync(c.exe, c.args, { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) {
      say(`elevate: not done (the consent was declined, or the elevated step failed: ${(r.stderr || r.stdout || '').trim().slice(0, 300)})`);
      process.exitCode = 1;
      return;
    }
    const out = install(deps); // the installed config now names the reset task, so the daemon may use it
    say(`elevate: done. Service reset task ${out.resetTask ?? '(not found after the consent)'}; watcher restarted with it.`);
  } else if (cmd === 'uninstall') {
    uninstall(deps);
    say(`uninstalled this user's watcher (${taskNames(deps.slug).watch}). An elevated service reset task, if any, stays: remove it from an administrator shell with schtasks /Delete /TN "${taskNames(deps.slug).reset}".`);
  } else {
    const s = installedStatus(deps);
    say({ ...s, resetTask: deps.schtasks(['/Query', '/TN', taskNames(deps.slug).reset]).ok ? taskNames(deps.slug).reset : null });
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
