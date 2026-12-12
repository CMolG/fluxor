// The final-reply poster's side of the supervisor (card://JAVA-2306): a provider whose launcher carries
// `postsFinalReply` is counted before its launch and posted after its run, and a provider without the flag is untouched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../scripts/lib/context.mjs';
import { LAUNCHERS } from '../scripts/lib/launchers/index.mjs';
import { liveDeps, tick } from '../scripts/lib/supervisor.mjs';

const T0 = 1_000_000;
const PICK = (provider) => JSON.stringify({ model: 'qwen', effort: 'low', key: 'JAVA-9', ...(provider ? { provider } : {}) });
const ENDED = { replyFile: '/r/reply.md', streamFile: '/r/stream.jsonl', exitCode: 0, killed: false };

/** One slot; `commands` answers each liaison command by its prefix, and `ran` records every command line. */
function world({ flagged = true, finalReply = { command: 'poster' }, count = '{"comments":3}', posted = '{"outcome":"posted, moved"}', ended = ENDED } = {}) {
  const ran = [];
  const log = [];
  const calls = [];
  const sessions = new Map();
  const deps = {
    agents: () => [...sessions.values()],
    launch: (slot) => {
      calls.push(['launch', slot.run.provider]);
      sessions.set('id1', { id: 'id1', status: 'busy' });
      return { id: 'id1' };
    },
    stop: (id, provider) => calls.push(['stop', id, provider]),
    rm: (id) => calls.push(['rm', id]),
    marker: () => sessions.get('id1')?.status === 'idle',
    clearMarker() {},
    relaunchMarker: () => null,
    clearRelaunch() {},
    idleMarker: () => false,
    clearIdle() {},
    activity: () => T0,
    setup: async () => ({ ok: true }),
    now: () => T0,
    readControl: () => ({}),
    writeState() {},
    refreshClaims() {},
    log: (l) => log.push(l),
    postsFinalReply: (p) => flagged && p === 'local-model',
    finalResult: () => ended,
    runLiaison: async (command) => {
      ran.push(command);
      if (command.startsWith('pick')) return { stdout: PICK('local-model') };
      if (command.includes('--count')) return count instanceof Error ? { error: 'exit 1' } : { stdout: count };
      return { stdout: posted };
    },
  };
  const ctx = { config: { ...DEFAULTS, pollSeconds: 0, doneGraceSeconds: 0, launchableProviders: ['claude-code', 'local-model'], pickRun: { command: 'pick' }, ...(finalReply ? { finalReply } : {}) } };
  const state = { machine: 'box', target: 't', slots: [{ n: 1, worktree: '/wt/loop-1', setup: 'done' }] };
  return { deps, ctx, state, ran, log, calls, sessions };
}

describe('final reply, supervisor side (JAVA-2306)', () => {
  test('a flagged launch counts the card\'s comments first, and keeps the count on the slot', async () => {
    const w = world();
    const s = await tick(w.ctx, w.state, w.deps, 'p');
    assert.match(w.ran[1], /^poster --count JAVA-9$/);
    assert.deepEqual(s.slots[0].finalReply, { card: 'JAVA-9', comments: 3 });
    assert.deepEqual(w.calls[0], ['launch', 'local-model']);
  });

  test('once the run ended, the poster runs before the stop and its outcome is logged', async () => {
    const w = world();
    let s = await tick(w.ctx, w.state, w.deps, 'p');
    w.sessions.get('id1').status = 'idle';
    s = await tick(w.ctx, s, w.deps, 'p');
    const post = w.ran.at(-1);
    assert.equal(post, "poster 'JAVA-9' '/r/reply.md' '/r/stream.jsonl' '0' '0' '3'");
    assert.ok(w.log.includes('slot 1: final reply posted, moved'));
    assert.ok(w.calls.findIndex((c) => c[0] === 'stop') >= 0);
    assert.equal(s.slots[0].finalReply, undefined);
  });

  test('a flagged launcher with no finalReply.command is refused and never launched', async () => {
    const w = world({ finalReply: null });
    const s = await tick(w.ctx, w.state, w.deps, 'p');
    assert.ok(!w.calls.some((c) => c[0] === 'launch'));
    assert.ok(w.log.some((l) => l.includes('provider local-model posts its final reply and finalReply.command is not set')));
    assert.equal(s.slots[0].id ?? null, null);
  });

  test('a count failure skips the launch this poll, without counting a failed start', async () => {
    const w = world({ count: new Error('down') });
    const s = await tick(w.ctx, w.state, w.deps, 'p');
    assert.ok(!w.calls.some((c) => c[0] === 'launch'));
    assert.ok(w.log.some((l) => /comment count for JAVA-9 failed/.test(l)));
    assert.ok(!s.slots[0].failedStarts);
  });

  test('Claude Code is unchanged: no count, no poster, no finalReply on the slot', async () => {
    const w = world({ flagged: false, finalReply: null });
    w.deps.runLiaison = async (command) => {
      w.ran.push(command);
      return { stdout: command.startsWith('pick') ? PICK() : '' };
    };
    let s = await tick(w.ctx, w.state, w.deps, 'p');
    w.sessions.get('id1').status = 'idle';
    s = await tick(w.ctx, s, w.deps, 'p');
    assert.deepEqual(w.ran.filter((c) => !c.startsWith('pick')), []);
    assert.equal(s.slots[0].finalReply, undefined);
  });
});

describe('the launchers carry the flag', () => {
  test('claude-code does not post a final reply, and liveDeps reads the flag from the launcher', () => {
    assert.equal(LAUNCHERS['claude-code']({ config: DEFAULTS }).postsFinalReply, undefined);
    assert.equal(liveDeps({ config: DEFAULTS }).postsFinalReply('claude-code'), false);
    assert.equal(liveDeps({ config: DEFAULTS }).postsFinalReply('unknown'), false);
  });
});
