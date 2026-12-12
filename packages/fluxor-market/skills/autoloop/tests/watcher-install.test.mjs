// The watcher's per-user install (JAVA-2233, owner 2026-11-15: it comes with setup and needs no
// administrator): one least-privilege task of the user's own, a copy under the user's data dir, an
// idempotent `ensure`, a config derived from the project, and the optional consent-dialog reset.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveConfig, slugOf } from '../scripts/lib/watcher/derive.mjs';
import { consentCommand, elevatedScript, encode } from '../scripts/lib/watcher/elevate.mjs';
import { WATCHER_VERSION } from '../scripts/lib/watcher/version.mjs';
import { ensure, hashTree, install, installDir, installedStatus, taskNames, taskXml, uninstall } from '../scripts/lib/watcher/install.mjs';

const sourceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const TREE = '\\\\wsl.localhost\\Ubuntu\\home\\c\\proj';
const config = { tree: TREE, distro: 'Ubuntu', repo: '/home/c/proj', projectId: 'p1', machine: 'BOX' };

/** A fake Task Scheduler: `tasks` is what exists; every call is recorded. */
function deps({ tasks: existing = [], ...over } = {}) {
  const calls = [];
  const tasks = new Set(existing);
  const schtasks = (a) => {
    calls.push(a);
    if (a[0] === '/Create') tasks.add(a[3]);
    if (a[0] === '/Delete') tasks.delete(a[3]);
    if (a[0] === '/Query' || a[0] === '/Run' || a[0] === '/End') return { ok: tasks.has(a[2]), out: '' };
    return { ok: true, out: '' };
  };
  return { calls, tasks, sourceDir, dataRoot: mkdtempSync(join(tmpdir(), 'lad-')), slug: 'proj', config, node: 'node.exe', schtasks, ...over };
}
const verbs = (calls) => calls.map((c) => c[0]);

test('the watcher task is the user\'s own: least privilege, at logon, in the root folder', () => {
  const w = taskXml({ command: 'x', args: 'y', elevated: false, atLogon: true });
  assert.match(w, /LeastPrivilege/);
  assert.doesNotMatch(w, /HighestAvailable/);
  assert.match(w, /LogonTrigger/);
  assert.equal(taskNames('proj').watch, 'autoloop-watcher-proj');
});

test('the logon trigger and the principal name the user (Windows refuses an any-user logon task to a non-admin)', () => {
  const w = taskXml({ command: 'x', args: 'y', elevated: false, atLogon: true, user: 'BOX\\c&o' });
  assert.match(w, /<LogonTrigger><Enabled>true<\/Enabled><UserId>BOX\\c&amp;o<\/UserId><\/LogonTrigger>/);
  assert.match(w, /<Principal id="Author"><UserId>BOX\\c&amp;o<\/UserId>/);
  const d = deps({ user: 'BOX\\c' });
  install(d);
  assert.match(readFileSync(join(installDir(d.dataRoot, 'proj'), 'watch.task.xml'), 'utf16le'), /<UserId>BOX\\c<\/UserId>/);
});

test('a refused task leaves nothing installed, so the next ensure tries again', () => {
  const d = deps();
  const refuse = (a) => (a[0] === '/Create' ? { ok: false, out: 'Access is denied.' } : d.schtasks(a));
  assert.throws(() => install({ ...d, schtasks: refuse }), /Access is denied/);
  assert.equal(installedStatus(d).installed, false);
  assert.equal(ensure(d).changed, true);
});

test('install copies under the user data dir, registers ONE task, and starts it now', () => {
  const d = deps();
  const out = install(d);
  assert.equal(out.target, installDir(d.dataRoot, 'proj'));
  assert.ok(existsSync(join(out.target, 'watch.mjs')) && existsSync(join(out.target, 'lib', 'watcher', 'ladder.mjs')));
  const creates = d.calls.filter((c) => c[0] === '/Create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0][3], 'autoloop-watcher-proj');
  assert.equal(readFileSync(join(out.target, 'watch.task.xml')).readUInt16LE(0), 0xfeff);
  assert.match(readFileSync(join(out.target, 'watch.task.xml'), 'utf16le'), /LeastPrivilege/);
  assert.deepEqual(verbs(d.calls).slice(-2), ['/End', '/Run']); // the old daemon ends, the new copy runs
  assert.equal(out.started, true);
  assert.equal(out.resetTask, null);
  assert.equal(JSON.parse(readFileSync(join(out.target, 'config.json'), 'utf8')).resetTask, undefined);
});

test('the installed config names the reset task only when that elevated task exists', () => {
  const d = deps({ tasks: [taskNames('proj').reset] });
  const out = install(d);
  assert.equal(out.resetTask, taskNames("proj").reset);
  assert.equal(JSON.parse(readFileSync(join(out.target, 'config.json'), 'utf8')).resetTask, taskNames('proj').reset);
});

test('ensure installs once, then does nothing while code, config and task are unchanged', () => {
  const d = deps();
  assert.equal(ensure(d).changed, true);
  const before = d.calls.filter((c) => c[0] === '/Create').length;
  const again = ensure(d);
  assert.equal(again.changed, false);
  assert.equal(d.calls.filter((c) => c[0] === '/Create').length, before);
  assert.equal(installedStatus(d).stale, false);
});

test('ensure reinstalls when the derived config changed, when the task is gone, and when the reset appears', () => {
  const d = deps();
  ensure(d);
  assert.equal(installedStatus({ ...d, config: { ...config, machine: 'OTHER' } }).stale, true);
  assert.equal(ensure({ ...d, config: { ...config, machine: 'OTHER' } }).changed, true);
  d.tasks.delete('autoloop-watcher-proj');
  assert.equal(ensure({ ...d, config: { ...config, machine: 'OTHER' } }).changed, true);
  d.tasks.add(taskNames('proj').reset);
  const withReset = ensure({ ...d, config: { ...config, machine: 'OTHER' } });
  assert.equal(withReset.changed, true);
  assert.equal(withReset.resetTask, taskNames('proj').reset);
});

test('the hash covers the code and the config', () => {
  assert.notEqual(hashTree(sourceDir, config), hashTree(sourceDir, { ...config, repo: '/elsewhere' }));
  assert.equal(hashTree(sourceDir, config), hashTree(sourceDir, { ...config }));
});

test('uninstall ends and deletes the user task and the copy, and leaves the elevated reset alone', () => {
  const d = deps({ tasks: [taskNames('proj').reset] });
  install(d);
  uninstall(d);
  assert.equal(installedStatus(d).installed, false);
  assert.ok(!d.tasks.has('autoloop-watcher-proj'));
  assert.ok(d.tasks.has(taskNames('proj').reset));
});

test('the config is derived from the UNC path and the harness configs; overrides win, tree does not move', () => {
  const files = {
    [join(TREE, '.harness', 'config', 'backlog.json')]: { project: { id: 'p-1' }, apiUrl: 'https://example.test/api/', machineName: 'hostname' },
    [join(TREE, '.harness', 'config', 'autoloop.json')]: { machineName: 'env:LOOPBOX', watcher: { $comment: 'x', enabled: true, repo: '/home/c/other', tree: 'C:\\evil' } },
  };
  const { config: c } = deriveConfig({ tree: TREE, env: { LOOPBOX: 'BOX-1' }, host: 'h', read: (f) => files[f] ?? null });
  assert.equal(c.distro, 'Ubuntu');
  assert.equal(c.repo, '/home/c/other');
  assert.equal(c.tree, TREE);
  assert.equal(c.projectId, 'p-1');
  assert.equal(c.officiumUrl, 'https://example.test/api');
  assert.equal(c.machine, 'BOX-1');
  assert.equal(c.docker, 'wsl');
  assert.ok(!('$comment' in c) && !('enabled' in c));
});

test('derived defaults: the production API base, COMPUTERNAME, the tree as repo; a non-WSL tree is refused', () => {
  const { config: c } = deriveConfig({ tree: TREE, env: { COMPUTERNAME: 'CARLOS' }, host: 'h', read: () => null });
  assert.equal(c.officiumUrl, 'https://javadaba.com/api');
  assert.equal(c.machine, 'CARLOS');
  assert.equal(c.repo, '/home/c/proj');
  assert.equal(c.projectId, null);
  assert.ok(deriveConfig({ tree: 'C:\\code\\proj', env: {}, read: () => null }).error);
  assert.equal(slugOf(TREE), 'proj');
});

test('the elevated script is fixed: the reset script and task travel inside it, land in the known Program Files folder, locked to admins', () => {
  const reset = readFileSync(join(sourceDir, 'lib', 'watcher', 'reset-wsl.ps1'));
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const s = elevatedScript({ slug: 'proj', resetScript: reset, systemPowershell: ps });
  assert.ok(s.includes(reset.toString('base64')), 'the reset script is embedded, not read from a file');
  assert.match(s, /GetFolderPath\('ProgramFiles'\)/);
  assert.doesNotMatch(s, /\$env:ProgramFiles|LOCALAPPDATA|AppData/i);
  assert.match(s, /\/inheritance:r/);
  assert.match(s, /\*S-1-5-32-544:\(OI\)\(CI\)F/);
  assert.match(s, /\*S-1-5-32-545:\(OI\)\(CI\)RX/);
  assert.match(s, /\/Create \/F \/TN 'autoloop-watcher\\proj-wsl-reset'/);
  const xml = Buffer.from(/FromBase64String\('([^']+)'\)\)\.Replace/.exec(s)[1], 'base64').toString('utf8');
  assert.match(xml, /HighestAvailable/);
  assert.match(xml, /-File &quot;__AUTOLOOP_WATCHER_DIR__\\reset-wsl\.ps1&quot;/);
});

test('the consent command asks Windows (RunAs) and carries exactly the elevated script', () => {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const c = consentCommand({ slug: 'proj', sourceDir, systemPowershell: ps });
  assert.equal(c.exe, ps);
  const inner = c.args[3];
  assert.match(inner, /-Verb RunAs -Wait -PassThru/);
  const encoded = /'-EncodedCommand','([^']+)'/.exec(inner)[1];
  const reset = readFileSync(join(sourceDir, 'lib', 'watcher', 'reset-wsl.ps1'));
  assert.equal(encoded, encode(elevatedScript({ slug: 'proj', resetScript: reset, systemPowershell: ps })));
  assert.ok(inner.length < 30_000, 'fits a Windows command line');
});

test('a slug with a quote cannot break out of the elevated script', () => {
  const s = elevatedScript({ slug: "a'b", resetScript: Buffer.from('x'), systemPowershell: 'p.exe' });
  assert.match(s, /'autoloop-watcher\\a''b'/);
});

test('an installed watcher newer than this copy is kept, an older or unversioned one is replaced', () => {
  const d = deps();
  ensure(d);
  const target = installDir(d.dataRoot, d.slug);
  assert.equal(readFileSync(join(target, 'installed.version'), 'utf8'), WATCHER_VERSION);

  writeFileSync(join(target, 'installed.version'), '99.0.0');
  writeFileSync(join(target, 'installed.sha256'), 'other-code');
  const kept = ensure(d);
  assert.deepEqual([kept.changed, kept.kept, kept.installedVersion], [false, true, '99.0.0']);
  assert.equal(readFileSync(join(target, 'installed.version'), 'utf8'), '99.0.0');

  writeFileSync(join(target, 'installed.version'), '0.0.1');
  assert.equal(ensure(d).changed, true);
  assert.equal(readFileSync(join(target, 'installed.version'), 'utf8'), WATCHER_VERSION);

  rmSync(join(target, 'installed.version'));
  writeFileSync(join(target, 'installed.sha256'), 'other-code');
  assert.equal(ensure(d).changed, true);
});

test('the same version with a changed config is replaced', () => {
  const d = deps();
  ensure(d);
  assert.equal(ensure({ ...d, config: { ...config, machine: 'OTHER' } }).changed, true);
});
