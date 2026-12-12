// The child launcher: a slot's session is a detached `claude -p` process, listed from its child file.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { launcherFor } from '../scripts/lib/launchers/index.mjs';
import { alive, childSettings, createChild, killTree, TRANSCRIPT_GRACE_MS } from '../scripts/lib/launchers/claude-code-child.mjs';
import { sessionBlock, writeSession } from '../scripts/lib/session-block.mjs';

const world = () => {
  const dir = mkdtempSync(join(tmpdir(), 'child-launcher-'));
  mkdirSync(join(dir, 'state'));
  const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: { ...DEFAULTS, claude: { ...DEFAULTS.claude, command: 'claude' } } };
  return { dir, ctx };
};
const child = (over = {}) => ({ id: 'c-1', pid: 1, sessionId: 's1', name: 'loop-1', cwd: '/w', startedAt: Date.now(), ...over });
const put = (ctx, n, c) => writeFileSync(`${ctx.stateDir}/slot-${n}.child.json`, JSON.stringify(c));

describe('child mode', () => {
  test('is the default, and `background: true` keeps the --bg launcher', () => {
    const { ctx } = world();
    assert.equal(launcherFor(ctx, 'claude-code').list.length, 0, 'child list takes no args');
    const bg = launcherFor({ ...ctx, config: { ...ctx.config, claude: { ...ctx.config.claude, background: true } } }, 'claude-code');
    assert.equal(typeof bg.list, 'function');
    assert.notEqual(bg.list.toString(), launcherFor(ctx, 'claude-code').list.toString());
  });

  test('a live pid with a transcript is busy; an exited pid is idle', () => {
    const { ctx } = world();
    put(ctx, 1, child({ id: 'c-1', sessionId: 'a' }));
    put(ctx, 2, child({ id: 'c-2', sessionId: 'b', name: 'loop-2' }));
    const l = createChild(ctx, { command: 'claude', transcriptMtime: () => 1, isAlive: (pid) => pid === 1 && false });
    assert.deepEqual(l.list().map((e) => e.status), ['idle', 'idle']);
    const live = createChild(ctx, { command: 'claude', transcriptMtime: () => 1, isAlive: () => true });
    assert.deepEqual(live.list().map((e) => e.status), ['busy', 'busy']);
    assert.equal(live.list()[0].sessionId, 'a');
  });

  test('a reused pid with no transcript past the grace reads idle, a young one busy', () => {
    const { ctx } = world();
    put(ctx, 1, child({ startedAt: Date.now() - TRANSCRIPT_GRACE_MS - 1000 }));
    put(ctx, 2, child({ id: 'c-2', name: 'loop-2', startedAt: Date.now() }));
    const l = createChild(ctx, { command: 'claude', transcriptMtime: () => null, isAlive: () => true });
    assert.deepEqual(l.list().map((e) => e.status), ['idle', 'busy']);
  });

  test('stop kills the tree of the child, and remove deletes its file', () => {
    const { ctx } = world();
    put(ctx, 1, child({ pid: 4242 }));
    const killed = [];
    const l = createChild(ctx, { command: 'claude', transcriptMtime: () => 1, isAlive: () => true, kill: (pid) => killed.push(pid) });
    l.stop('c-1');
    assert.deepEqual(killed, [4242]);
    l.remove('c-1');
    assert.equal(existsSync(`${ctx.stateDir}/slot-1.child.json`), false);
    assert.deepEqual(l.list(), []);
  });

  test('killTree uses taskkill on win32 and the process group elsewhere', () => {
    const runs = [];
    killTree(7, { platform: 'win32', run: (...a) => runs.push(a) });
    assert.deepEqual(runs[0].slice(0, 2), ['taskkill', ['/PID', '7', '/T', '/F']]);
    const sent = [];
    killTree(7, { platform: 'linux', kill: (...a) => sent.push(a) });
    assert.deepEqual(sent, [[-7, 'SIGTERM']]);
    assert.equal(alive(process.pid), true);
  });

  test('the settings turn the git snapshot off and carry the slot env', () => {
    const s = childSettings({ AUTOLOOP_SLOT: '1' }, ['AUTOLOOP_SLOT'], '');
    assert.equal(s.includeGitInstructions, false);
    assert.equal(s.env.AUTOLOOP_SLOT, '1');
  });

  test('the per-session values are written for `slot`, and never differ the prompt', () => {
    const { ctx } = world();
    const path = `${ctx.stateDir}/slot-1.session.json`;
    assert.deepEqual(sessionBlock(path), { data: null, text: '' });
    writeSession(path, { PICK: 'Your card is `K-1`.', MODEL: 'm', EFFORT: 'e', TIER: 'write', LIGHT: 'Not light.' });
    const b = sessionBlock(path);
    assert.match(b.text, /Your card is `K-1`\./);
    assert.match(b.text, /model `m` with effort `e` and tool tier `write`/);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).model, 'm');
  });
});
