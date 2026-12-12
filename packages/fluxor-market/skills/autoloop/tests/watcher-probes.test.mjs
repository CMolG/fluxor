// The watcher's probes, snapshot and notifications on injected exec and fetch (JAVA-2233).
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, loopStalled } from '../scripts/lib/watcher/probes.mjs';
import { build, load, sanitize, save } from '../scripts/lib/watcher/snapshot.mjs';
import { message, postFault, toastScript } from '../scripts/lib/watcher/notify.mjs';
import { refusal } from '../scripts/lib/watcher/runner.mjs';

const cfg = { distro: 'Ubuntu', tree: '//wsl.localhost/Ubuntu/x', devApiUrl: 'http://localhost:8088/q/health/ready', loopStaleMinutes: 10 };
const ran = (code, stdout = '') => ({ code, stdout, stderr: '', timedOut: false, ms: 1 });
const NOW = 1_000_000_000;

describe('probes', () => {
  test('a hung WSL: wsl false, and the UNC status probe is not even tried', async () => {
    const calls = [];
    const exec = async (cmd) => (calls.push(cmd.exe), cmd.exe === 'wsl.exe' ? { ...ran(null), timedOut: true } : ran(0));
    const p = await collect({ cfg, exec, platform: 'win32', now: NOW });
    assert.equal(p.wsl, false);
    assert.equal(p.loopStalled, false);
    assert.ok(!calls.includes('node'));
  });

  test('macOS and Linux skip the WSL probe', async () => {
    const p = await collect({ cfg, exec: async () => ran(0, '{"running":false}'), platform: 'linux', now: NOW });
    assert.equal(p.wsl, undefined);
  });

  test('stalled: running, not standing by, state older than the threshold', () => {
    assert.equal(loopStalled({ running: true, updatedAt: NOW - 11 * 60_000 }, NOW, 10), true);
    assert.equal(loopStalled({ running: true, updatedAt: NOW - 5 * 60_000 }, NOW, 10), false);
    assert.equal(loopStalled({ running: true, standby: true, updatedAt: 0 }, NOW, 10), false);
    assert.equal(loopStalled({ running: false, updatedAt: 0 }, NOW, 10), false);
  });

  test('the dev API is probed only when the snapshot recorded one', async () => {
    let hits = 0;
    const fetchFn = async () => (hits++, { status: 503 });
    const exec = async () => ran(0, '{"running":false}');
    assert.equal((await collect({ cfg, exec, fetchFn, platform: 'win32', now: NOW })).devApi, undefined);
    assert.equal(hits, 0);
    const p = await collect({ cfg, exec, fetchFn, platform: 'win32', now: NOW, snapshot: { devApi: { dir: '/home/x' } } });
    assert.equal(p.devApi, false);
    assert.equal(p.devApiWanted, true);
  });
});

describe('snapshot', () => {
  test('keeps only validated fields and allowlisted env keys', () => {
    const s = sanitize({
      containers: ['javadaba-postgres', 'bad name; rm -rf /', 42],
      devApi: { dir: '/home/dev/api-run', env: { QUARKUS_PROFILE: 'dev', ADMIN_TOKEN: 'secret-token', JAVADABA_FEDERATION_RELEASED_APPS: 'a,b' } },
      binfmt: true,
    });
    assert.deepEqual(s.containers, ['javadaba-postgres']);
    assert.deepEqual(s.devApi, { dir: '/home/dev/api-run', env: { JAVADABA_FEDERATION_RELEASED_APPS: 'a,b', QUARKUS_PROFILE: 'dev' }, jar: null, javaArgs: [] });
    assert.equal(sanitize({ devApi: { dir: '/etc/../root' } }).devApi, null);
    assert.equal(sanitize({ devApi: { dir: 'relative' } }).devApi, null);
    assert.ok(!JSON.stringify(s).includes('secret-token'));
  });

  test('builds from the loop status and the script output; a bad pid or target is dropped', () => {
    const snap = build({ status: { running: true, pid: 'x; rm', slots: [{}, {}], target: 'feat/cb', phases: ['action'], standby: true }, scriptOutput: 'not json', now: 5 });
    assert.deepEqual(snap.loop, { pid: null, slots: 2, target: 'feat/cb', phases: ['action'], standby: true });
    assert.deepEqual(snap.containers, []);
  });

  test('round-trips through a file, and a missing file loads null', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'snap-')), 'a', 'snapshot.json');
    save(f, { at: 1 });
    assert.deepEqual(load(f), { at: 1 });
    assert.equal(load(f + '.none'), null);
  });
});

describe('notify', () => {
  test('a recovery after a WSL restart tells the owner the tmux sessions are gone', () => {
    assert.match(message('recovered', 'wsl-hung', true), /tmux sessions \(production shell included\) are gone/);
    assert.doesNotMatch(message('recovered', 'docker-down', false), /tmux/);
  });

  test('the toast text is a quoted literal, and the toast command passes the allowlist', () => {
    const script = toastScript("it's $(Restart) ok\n; evil");
    assert.match(script, /CreateTextNode\('it''s \$\(Restart\) ok ; evil'\)/);
    assert.equal(refusal({ exe: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }, {}), null);
    assert.ok(refusal({ exe: 'powershell.exe', args: ['-Command', 'whoami'] }, {}));
  });

  test('the token goes in a header only, never in the body, and a failure never throws', async () => {
    let seen;
    const fetchFn = async (url, init) => ((seen = { url, init }), { ok: true });
    const r = await postFault({ url: 'https://x.test', projectId: 'p', machine: 'm', kind: 'wsl-hung', phase: 'open', rung: 'stop-loop', since: 1 }, { fetchFn, token: 'TOKEN-123' });
    assert.equal(r.ok, true);
    assert.equal(seen.init.headers.authorization, 'Bearer TOKEN-123');
    assert.ok(!seen.init.body.includes('TOKEN-123'));
    assert.deepEqual(await postFault({ url: 'u', projectId: 'p' }, { fetchFn: async () => { throw new Error('down'); }, token: 't' }), { ok: false });
    assert.deepEqual(await postFault({ url: 'u', projectId: 'p' }, { token: null }), { ok: false });
  });

  test('no token reaches a snapshot file or the toast', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'snap-')), 'snapshot.json');
    save(f, build({ status: {}, scriptOutput: JSON.stringify({ devApi: { dir: '/home/a', env: { ADMIN_TOKEN: 'TOKEN-123' } } }), now: 1 }));
    assert.ok(!readFileSync(f, 'utf8').includes('TOKEN-123'));
    assert.ok(!toastScript(message('open', 'wsl-hung')).includes('TOKEN'));
    writeFileSync(f, '');
  });
});
