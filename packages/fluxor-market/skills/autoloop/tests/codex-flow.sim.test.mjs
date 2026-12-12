// The slot lifecycle on Codex and `local` (JAVA-2229): the REAL tick over the REAL codex launcher, with a fake `codex`
// that waits for a finish file, then writes its reply and a stream line and exits 0, so the child's exit, its exit
// code and `result` are the real ones. Skipped on Windows: the fake is a shell script.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { after, afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { launcherFor, providerOf } from '../scripts/lib/launchers/index.mjs';
import { launchPlan, tick } from '../scripts/lib/supervisor.mjs';

const posix = { skip: process.platform === 'win32' && 'the fake codex is a shell script' };

const FAKE = (dir) => `#!/bin/sh
while [ "$1" != "" ]; do [ "$1" = "-o" ] && reply="$2"; shift; done
echo '{"type":"thread.started"}'
while [ ! -e '${dir}/finish' ]; do sleep 0.05; done
printf 'the final reply' > "$reply"
echo '{"type":"turn.completed"}'
`;

let w;
afterEach(() => {
  if (!w) return;
  writeFileSync(join(w.dir, 'finish'), '');
  w = null;
});

function world(provider, { finalReply = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-world-'));
  const bin = join(dir, 'codex');
  writeFileSync(bin, FAKE(dir));
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, 'state'));
  const config = { ...DEFAULTS, pollSeconds: 15, startTimeoutSeconds: 120, idleMinutes: 30, doneGraceSeconds: 60, maxFailedStarts: 3, codex: { ...DEFAULTS.codex, command: bin, local: { args: [] } } };
  if (finalReply) Object.assign(config, { finalReply: { command: 'post-it' }, pickRun: { command: 'pick' }, launchableProviders: ['claude-code', 'codex', 'local'] });
  const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config };
  const o = { dir, now: 1_000_000_000, ctx, markers: new Set(), relaunch: new Map(), rm: [], stopped: [], launches: [], liaison: [], silent: new Set() };
  const deps = {
    agents: () => launcherFor(ctx, provider).list(),
    now: () => o.now,
    readControl: () => ({}),
    marker: (slot) => o.markers.has(slot.n),
    clearMarker: (slot) => o.markers.delete(slot.n),
    idleMarker: () => false,
    clearIdle: () => {},
    heldMarker: () => false,
    relaunchMarker: (slot) => o.relaunch.get(slot.n) ?? null,
    clearRelaunch: (slot) => o.relaunch.delete(slot.n),
    activity: (slot, session) => (o.silent.has(slot.n) ? 0 : launcherFor(ctx, provider).activity(slot, session) ?? o.now),
    launch: async (slot, prompt, env) => {
      const p = providerOf(slot.run);
      const l = launcherFor(ctx, p);
      const r = p === 'claude-code' ? { id: 'claude-stub' } : await l.launch(launchPlan(ctx, slot, env), { ...slot, worktree: dir }, prompt);
      if (p !== 'claude-code') {
        const child = JSON.parse(readFileSync(join(ctx.stateDir, `slot-${slot.n}.child.json`), 'utf8'));
        after(() => rmSync(dirname(child.replyFile), { recursive: true, force: true }));
      }
      o.launches.push({ provider: p, ...r });
      return r;
    },
    stop: (id, p) => { o.stopped.push([id, p]); launcherFor(ctx, p ?? provider).stop(id); },
    rm: (id, p) => { o.rm.push([id, p]); launcherFor(ctx, p ?? provider).remove(id); },
    postsFinalReply: (p) => launcherFor(ctx, p)?.postsFinalReply === true,
    finalResult: (id, p) => launcherFor(ctx, p)?.result?.(id) ?? null,
    runLiaison: async (command, env) => {
      o.liaison.push(command);
      if (command === 'pick') return { stdout: `{"model":"qwen","effort":"high","provider":"${provider}","key":"JAVA-1","toolTier":"write"}` };
      return { stdout: command.includes('--count') ? '{"comments": 2}' : '{"outcome": "posted"}' };
    },
    claimOf: () => null, unitPhase: async () => null, needsResume: () => false,
    writeState: () => {}, refreshClaims: () => {}, log: () => {},
  };
  o.state = { machine: 'm', target: 't', source: 'flag', slots: [{ n: 1, setup: 'done', cards: 2, worktree: dir, run: { provider, model: 'gpt-x', effort: provider === 'codex' ? 'low' : 'high', toolTier: 'write' } }] };
  o.step = async (seconds = 15) => {
    o.now += seconds * 1000;
    o.state = await tick(ctx, o.state, deps, 'p');
    return o.state;
  };
  o.finish = async () => {
    writeFileSync(join(dir, 'finish'), '');
    const l = launcherFor(ctx, provider);
    for (let i = 0; i < 100 && l.list().some((e) => e.status === 'busy'); i++) await new Promise((r) => setTimeout(r, 50));
  };
  return o;
}

describe('codex through tick', () => {
  test('launch, busy, then a marker and an exit recycle the slot and the next session starts', posix, async () => {
    w = world('codex');
    await w.step();
    assert.equal(w.launches.length, 1);
    const id = w.launches[0].id;
    const child = JSON.parse(readFileSync(`${w.ctx.stateDir}/slot-1.child.json`, 'utf8'));
    assert.ok(existsSync(child.streamFile), 'the stream file exists from the start');
    await w.step();
    assert.equal(w.launches.length, 1, 'busy: nothing to do');
    w.markers.add(1);
    await w.finish();
    await w.step();
    assert.deepEqual(w.rm, [[id, 'codex']]);
    assert.equal(readFileSync(child.replyFile, 'utf8'), 'the final reply');
    await w.step();
    assert.equal(w.launches.length, 2);
  });

  test('a relaunch from codex to claude-code stops and removes on codex, then starts on the new provider', posix, async () => {
    w = world('codex');
    await w.step();
    const id = w.launches[0].id;
    w.relaunch.set(1, { provider: 'claude-code', model: 'm2', effort: 'medium' });
    await w.finish();
    await w.step();
    assert.deepEqual(w.rm, [[id, 'codex']]);
    await w.step();
    assert.equal(w.launches[1].provider, 'claude-code');
  });

  test('a stalled session is stopped through the launcher: the tree is killed and the run reads killed', posix, async () => {
    w = world('codex');
    await w.step();
    const id = w.launches[0].id;
    w.silent.add(1);
    await w.step(31 * 60);
    assert.deepEqual(w.stopped, [[id, 'codex']]);
    const l = launcherFor(w.ctx, 'codex');
    for (let i = 0; i < 100 && l.result(id) === null; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(l.result(id)?.killed ?? true, true);
  });
});

describe('local through tick', () => {
  test('its final reply is posted once the run ends: count before the launch, the files and the exit after', posix, async () => {
    w = world('local', { finalReply: true });
    await w.step();
assert.ok(w.liaison.includes('post-it --count JAVA-1'), w.liaison.join(' | '));
    assert.equal(w.launches.length, 1);
    const child = JSON.parse(readFileSync(`${w.ctx.stateDir}/slot-1.child.json`, 'utf8'));
    w.markers.add(1);
    await w.finish();
    await w.step();
    const post = w.liaison.find((c) => c.startsWith('post-it ') && !c.includes('--count'));
    assert.ok(post.includes(`'${child.replyFile}'`) && post.includes(`'${child.streamFile}'`), post);
    assert.match(post, /'0' '0' '2'$/, 'exit 0, not killed, the comment count from before the launch');
  });

  test('a launch is refused while finalReply.command is not set', posix, async () => {
    w = world('local');
    await w.step();
    assert.equal(w.launches.length, 0);
  });
});
