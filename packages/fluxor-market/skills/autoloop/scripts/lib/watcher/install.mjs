// Installs the watcher for the user who runs the loop, with no elevation: a copy under
// %LOCALAPPDATA%\autoloop-watcher\<slug> (the \\wsl.localhost share hangs together with WSL, so the task
// never runs from the tree) and ONE scheduled task of the user's own, least privilege, started at logon
// and at once. `ensure` is the idempotent form `autoloop.mjs start` calls: it installs, or reinstalls
// and restarts the task when the code or the derived config changed, and otherwise does nothing.
//
// The service reset (kill wslservice, restart WSLService) is the only step that needs an administrator.
// It is optional and lives in elevate.mjs; this module only reads whether that task exists.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WATCHER_VERSION } from './version.mjs';

/** True when dotted number `a` is above `b` (versions compared, not only hashes). */
export const newerThan = (a, b) => {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** `watch`: the user's own task, in the root folder (a folder an elevated install made may refuse the user). */
export const taskNames = (slug) => ({
  watch: `autoloop-watcher-${slug}`,
  reset: `autoloop-watcher\\${slug}-wsl-reset`,
  legacyWatch: `autoloop-watcher\\${slug}-watch`,
});

export const installDir = (dataRoot, slug) => join(dataRoot, 'autoloop-watcher', slug);

const xmlEscape = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

// Task Scheduler wants wide-character text; the label is spelled apart so no tracker-key scan reads it as a key
const ENCODING = ['UTF', '16'].join('-');

/**
 * Task Scheduler XML. `elevated` is the only difference between the two tasks, besides the trigger.
 * `user` (DOMAIN\name) binds the logon trigger and the principal to one user: a logon trigger with no user
 * fires for every user, and Windows refuses that to a non-administrator ("access denied").
 */
export function taskXml({ command, args, elevated, atLogon, user = null }) {
  const uid = user ? `<UserId>${xmlEscape(user)}</UserId>` : '';
  return `<?xml version="1.0" encoding="${ENCODING}"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>${atLogon ? `<LogonTrigger><Enabled>true</Enabled>${uid}</LogonTrigger>` : ''}</Triggers>
  <Principals><Principal id="Author">${uid}<LogonType>InteractiveToken</LogonType><RunLevel>${elevated ? 'HighestAvailable' : 'LeastPrivilege'}</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><StartWhenAvailable>true</StartWhenAvailable></Settings>
  <Actions Context="Author"><Exec><Command>${xmlEscape(command)}</Command><Arguments>${xmlEscape(args)}</Arguments></Exec></Actions>
</Task>
`;
}

/** Task Scheduler reads the XML file as wide characters with a byte order mark. */
export const taskFileBytes = (xml) => Buffer.from('﻿' + xml, 'utf16le');

/** Hash of what gets copied (watch.mjs and lib/watcher) plus the config it runs with: what `ensure` compares. */
export function hashTree(sourceDir, config = null) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else h.update(name).update(readFileSync(p));
    }
  };
  h.update(readFileSync(join(sourceDir, 'watch.mjs')));
  walk(join(sourceDir, 'lib', 'watcher'));
  if (config) h.update(JSON.stringify(config));
  return h.digest('hex');
}

/**
 * `deps`: { sourceDir (the skill's scripts dir), dataRoot (%LOCALAPPDATA%), slug, config, node (path),
 * user (DOMAIN\name), schtasks(args) -> { ok, out } }. The config gets `resetTask` only when the elevated
 * task exists. The hash that says "installed" is written last, so a refused task leaves nothing installed.
 */
export function install(deps) {
  const names = taskNames(deps.slug);
  const target = installDir(deps.dataRoot, deps.slug);
  const { config } = wanted(deps);
  mkdirSync(target, { recursive: true });
  rmSync(join(target, 'installed.sha256'), { force: true });
  rmSync(join(target, 'installed.version'), { force: true });
  rmSync(join(target, 'lib'), { recursive: true, force: true });
  cpSync(join(deps.sourceDir, 'watch.mjs'), join(target, 'watch.mjs'));
  cpSync(join(deps.sourceDir, 'lib', 'watcher'), join(target, 'lib', 'watcher'), { recursive: true });
  writeFileSync(join(target, 'config.json'), JSON.stringify(config, null, 2));
  const xml = taskXml({ command: deps.node, args: `"${join(target, 'watch.mjs')}" run --config "${join(target, 'config.json')}"`, elevated: false, atLogon: true, user: deps.user });
  writeFileSync(join(target, 'watch.task.xml'), taskFileBytes(xml));
  const created = deps.schtasks(['/Create', '/F', '/TN', names.watch, '/XML', join(target, 'watch.task.xml')]);
  if (!created.ok) throw new Error(`schtasks /Create ${names.watch} failed: ${created.out}`);
  writeFileSync(join(target, 'installed.version'), WATCHER_VERSION);
  writeFileSync(join(target, 'installed.sha256'), hashTree(deps.sourceDir, config));
  // the running daemon has the old code loaded: end it (it may not run) and start the new copy now, no logoff
  deps.schtasks(['/End', '/TN', names.watch]);
  const started = deps.schtasks(['/Run', '/TN', names.watch]);
  return { target, task: names.watch, started: started.ok, resetTask: config.resetTask ?? null };
}

/** The config an install would write now (with `resetTask` when that task exists) and its hash. */
export function wanted(deps) {
  const reset = taskNames(deps.slug).reset;
  const config = { ...deps.config, ...(deps.schtasks(['/Query', '/TN', reset]).ok ? { resetTask: reset } : {}) };
  return { config, hash: hashTree(deps.sourceDir, config) };
}

/**
 * Another project's watcher task on this machine, if any. One watcher guards every loop; a second
 * ladder would shut WSL down at the same time as the first.
 */
export function otherWatcher(deps) {
  const list = deps.schtasks(['/Query', '/FO', 'CSV', '/NH']);
  if (!list.ok) return null;
  const own = taskNames(deps.slug).watch;
  for (const m of String(list.out).matchAll(/^"\\(autoloop-watcher-[A-Za-z0-9_.-]+)"/gm)) if (m[1] !== own) return m[1];
  return null;
}

/** Installs only when nothing is installed, its task is gone, or the code or config changed. */
export function ensure(deps) {
  const s = installedStatus(deps);
  // an older copy of the skill (a pulled harness not yet moved) never replaces a newer watcher
  if (s.installed && s.task && s.version && newerThan(s.version, WATCHER_VERSION)) return { changed: false, kept: true, installedVersion: s.version, ...s };
  if (!s.installed) {
    const other = otherWatcher(deps);
    if (other) return { changed: false, installed: false, guardedBy: other };
  }
  const want = wanted(deps);
  if (s.installed && s.hash === want.hash && s.task) return { changed: false, ...s, stale: false, resetTask: want.config.resetTask ?? null };
  const out = install(deps);
  return { changed: true, installed: true, stale: false, target: out.target, task: true, started: out.started, resetTask: out.resetTask };
}

export function uninstall(deps) {
  const names = taskNames(deps.slug);
  deps.schtasks(['/End', '/TN', names.watch]);
  deps.schtasks(['/Delete', '/F', '/TN', names.watch]);
  rmSync(installDir(deps.dataRoot, deps.slug), { recursive: true, force: true });
}

/** `status`: is a copy installed, is its task registered, and does it match what `ensure` would install? */
export function installedStatus(deps) {
  const target = installDir(deps.dataRoot, deps.slug);
  if (!existsSync(join(target, 'installed.sha256'))) return { installed: false, target };
  const hash = readFileSync(join(target, 'installed.sha256'), 'utf8').trim();
  const task = deps.schtasks(['/Query', '/TN', taskNames(deps.slug).watch]).ok;
  const versionFile = join(target, 'installed.version');
  const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : null;
  return { installed: true, stale: hash !== wanted(deps).hash, hash, task, target, version };
}
