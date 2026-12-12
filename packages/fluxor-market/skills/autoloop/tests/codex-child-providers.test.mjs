// JAVA-2759: what the first live Codex loop on a WSL tree found. The reply file stays off the state dir (`codex -o`
// refuses a UNC path), and the supervisor reads each child through its own provider's launcher, through the REAL
// `liveDeps`, not an injected `agents` as the flow simulation does.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { after, afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { launcherFor } from '../scripts/lib/launchers/index.mjs';
import { rolloutOf, threadOf } from '../scripts/lib/launchers/codex.mjs';
import { launchPlan, liveDeps } from '../scripts/lib/supervisor.mjs';

const posix = { skip: process.platform === 'win32' && 'the fake codex is a shell script' };
const made = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world({ launchable = ['claude-code', 'codex'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-providers-'));
  made.push(dir);
  const bin = join(dir, 'codex');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n');
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, 'state'));
  const config = { ...DEFAULTS, launchableProviders: launchable, codex: { ...DEFAULTS.codex, command: bin } };
  return { dir, ctx: { fs: (p) => p, stateDir: join(dir, 'state'), config } };
}

const put = (ctx, n, entry) => writeFileSync(`${ctx.stateDir}/slot-${n}.child.json`, JSON.stringify({ name: `loop-${n}`, cwd: '/w', startedAt: Date.now(), ...entry }));
const readChild = (ctx, n) => JSON.parse(readFileSync(`${ctx.stateDir}/slot-${n}.child.json`, 'utf8'));

async function launch(w, n = 1) {
  const slot = { n, worktree: w.dir, run: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' } };
  const launcher = launcherFor(w.ctx, 'codex');
  const started = await launcher.launch(launchPlan(w.ctx, slot, {}), slot, 'do the card');
  assert.ok(started.id, JSON.stringify(started));
  const entry = readChild(w.ctx, n);
  after(() => rmSync(dirname(entry.replyFile), { recursive: true, force: true }));
  return entry;
}

describe('the codex reply file', () => {
  test('lives under the OS temp dir, never in the state dir', posix, async () => {
    const w = world();
    const entry = await launch(w);
    assert.ok(entry.replyFile.startsWith(tmpdir()), entry.replyFile);
    assert.ok(!entry.replyFile.startsWith(w.ctx.stateDir), 'a UNC state dir would hand `codex -o` a path it refuses');
    assert.ok(entry.streamFile.startsWith(w.ctx.stateDir), 'the stream is the supervisor\'s own file, read in place');
  });

  test('a slot\'s next launch clears its previous reply and keeps the other slot\'s', posix, async () => {
    const w = world();
    const first = await launch(w, 1);
    const other = await launch(w, 2);
    writeFileSync(first.replyFile, 'old');
    writeFileSync(other.replyFile, 'other');
    const second = await launch(w, 1);
    assert.equal(existsSync(first.replyFile), false);
    assert.equal(readFileSync(other.replyFile, 'utf8'), 'other');
    assert.notEqual(second.replyFile, first.replyFile);
  });

  test('two state dirs never share a reply folder', posix, async () => {
    const [a, b] = [world(), world()];
    const [ea, eb] = [await launch(a), await launch(b)];
    assert.notEqual(join(ea.replyFile, '..'), join(eb.replyFile, '..'));
  });
});

describe('the supervisor\'s session list', () => {
  test('a working Codex child is busy, read through its own launcher', posix, async () => {
    const w = world();
    const entry = await launch(w);
    put(w.ctx, 1, { ...entry, id: 'c-codex', pid: process.pid, startedAt: Date.now() - 10 * 60_000 });
    writeFileSync(entry.streamFile, '{"type":"item.completed"}\n');
    assert.deepEqual(liveDeps(w.ctx).agents().map((a) => [a.id, a.status]), [['c-codex', 'busy']]);
  });

  test('each child is listed once, by its own provider: a Codex one beside a Claude one with no provider field', () => {
    const w = world();
    const stream = join(w.dir, 'stream.jsonl');
    writeFileSync(stream, '{}\n');
    put(w.ctx, 1, { id: 'c-1', pid: process.pid, sessionId: 's1', provider: 'codex', streamFile: stream, startedAt: Date.now() - 10 * 60_000 });
    put(w.ctx, 2, { id: 'c-2', pid: process.pid, sessionId: 's2', startedAt: Date.now() - 10 * 60_000 });
    const listed = liveDeps(w.ctx).agents().map((a) => [a.id, a.status]).sort();
    assert.deepEqual(listed, [['c-1', 'busy'], ['c-2', 'idle']], 'the Claude child has no transcript and no grace left');
  });

  test('a provider the machine does not launch is not listed', () => {
    const w = world({ launchable: ['claude-code'] });
    put(w.ctx, 1, { id: 'c-1', pid: process.pid, sessionId: 's1', provider: 'codex', streamFile: join(w.dir, 'none'), startedAt: Date.now() });
    assert.deepEqual(liveDeps(w.ctx).agents(), []);
  });

  test('a stop or a remove still reaches a child whose provider the slot has left', () => {
    const w = world();
    put(w.ctx, 1, { id: 'c-1', pid: 999_999_991, sessionId: 's1', provider: 'codex', startedAt: Date.now() });
    liveDeps(w.ctx).rm('c-1', 'claude-code');
    assert.equal(existsSync(`${w.ctx.stateDir}/slot-1.child.json`), false);
  });
});

describe('the codex usage source (JAVA-2843)', () => {
  const THREAD = '01a23ccd-bcbb-7021-a9fd-a9acfb56fe91';
  function home() {
    const dir = mkdtempSync(join(tmpdir(), 'codex-home-'));
    made.push(dir);
    const day = join(dir, 'sessions/2026/12/03');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-2026-12-03T17-47-43-${THREAD}.jsonl`), '');
    writeFileSync(join(day, 'rollout-2026-12-03T17-47-44-other-thread.jsonl'), '');
    return dir;
  }

  test('the thread is the stream\'s first line, and the rollout is the file named for it', () => {
    const w = world();
    const stream = join(w.dir, 'stream.jsonl');
    writeFileSync(stream, `{"type":"thread.started","thread_id":"${THREAD}"}\n{"type":"turn.started"}\n`);
    assert.equal(threadOf(stream), THREAD);
    assert.equal(rolloutOf(THREAD, home()).endsWith(`rollout-2026-12-03T17-47-43-${THREAD}.jsonl`), true);
    assert.equal(rolloutOf('missing', home()), null);
    assert.equal(threadOf(join(w.dir, 'none.jsonl')), null);
  });

  test('the launcher hands the supervisor the rollout and the thread of the slot\'s last run', posix, () => {
    const w = world();
    const codexHome = home();
    const stream = join(w.dir, 'stream.jsonl');
    writeFileSync(stream, `{"type":"thread.started","thread_id":"${THREAD}"}\n`);
    put(w.ctx, 3, { provider: 'codex', streamFile: stream });
    const was = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;
    try {
      const launcher = launcherFor(w.ctx, 'codex');
      assert.equal(launcher.sessionOf({ n: 3 }), THREAD);
      assert.ok(launcher.transcript({ n: 3 }).endsWith(`-${THREAD}.jsonl`));
      assert.equal(launcher.sessionOf({ n: 4 }), null);
      assert.equal(launcher.transcript({ n: 4 }), null);
    } finally {
      if (was === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = was;
    }
  });
});
