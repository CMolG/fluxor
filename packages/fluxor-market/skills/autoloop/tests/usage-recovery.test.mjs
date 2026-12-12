// A session that died before its Stop never reported its usage: the supervisor reports it from the transcript.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { recoverUsage, UNPLANNED_ENDS } from '../scripts/lib/usage-recovery.mjs';

const config = { usageRecovery: { command: 'node usage.mjs' } };
const slot = { n: 2, worktree: '/wt/loop-2', sessionId: 'sess-1' };

function deps(transcript = '/home/me/.claude/projects/-wt-loop-2/sess-1.jsonl') {
  const ran = [];
  return { ran, transcriptOf: () => transcript, runLiaison: async (command, env) => ran.push([command, env]) };
}

describe('usage recovery', () => {
  test('a session gone without its Stop is reported from its transcript, once, with the machine', async () => {
    for (const action of UNPLANNED_ENDS) {
      const d = deps();
      assert.equal(await recoverUsage(d, config, slot, action, { OFFICIUM_MACHINE: 'box-loop-2' }), true);
      assert.deepEqual(d.ran, [["node usage.mjs --transcript '/home/me/.claude/projects/-wt-loop-2/sess-1.jsonl' --session 'sess-1'",
        { OFFICIUM_MACHINE: 'box-loop-2' }]]);
    }
  });

  test('a planned end, a slot with no session id, no transcript or no command reports nothing', async () => {
    for (const [cfg, s, action, transcript] of [
      [config, slot, 'recycle', '/t.jsonl'],
      [config, slot, 'relaunch', '/t.jsonl'],
      [config, { ...slot, sessionId: undefined }, 'forget', '/t.jsonl'],
      [config, slot, 'forget', null],
      [{}, slot, 'forget', '/t.jsonl'],
    ]) {
      const d = deps(transcript);
      assert.equal(await recoverUsage(d, cfg, s, action), false);
      assert.deepEqual(d.ran, []);
    }
  });

  test('a quote in a path cannot break out of its argument', async () => {
    const d = deps("/x/it's.jsonl");
    await recoverUsage(d, config, slot, 'forget');
    assert.match(d.ran[0][0], /--transcript '\/x\/it'\\''s\.jsonl'/);
  });

  test('a Codex run is reported from its rollout under its thread, not the supervisor\'s session id (JAVA-2843)', async () => {
    const d = { ...deps('/home/me/.codex/sessions/2026/12/03/rollout-t-thread-9.jsonl'), sessionOf: () => 'thread-9' };
    assert.equal(await recoverUsage(d, config, slot, 'forget'), true);
    assert.deepEqual(d.ran.map(([command]) => command), ["node usage.mjs --transcript '/home/me/.codex/sessions/2026/12/03/rollout-t-thread-9.jsonl' --session 'thread-9'"]);
  });

  test('a Codex run that never opened a thread reports nothing', async () => {
    const d = { ...deps('/x.jsonl'), sessionOf: () => null };
    assert.equal(await recoverUsage(d, config, { ...slot, sessionId: undefined }, 'forget'), false);
  });
});

test('Codex reconciles completed slots before reuse, with the original context and launch identity', async () => {
  const d = { ...deps('/rollout.jsonl'), sessionOf: () => 'thread' };
  const s = { ...slot, run: { provider: 'codex' }, unitKey: 'ABC-1', launchId: 'launch-1',
    workerContext: { env: { AUTOLOOP_CHECKPOINT: 'ABC-1', AUTOLOOP_CONTEXT_DIR: '/context' } } };
  for (const action of ['recycle', 'relaunch', 'park', 'hold', 'stop', 'pause']) {
    assert.equal(await recoverUsage(d, config, s, action), true);
    const [cmd, env] = d.ran.at(-1);
    assert.match(cmd, /--session 'thread'/);
    assert.equal(env.AUTOLOOP_SESSION_ID, 'launch-1');
    assert.equal(env.AUTOLOOP_CHECKPOINT, 'ABC-1');
    assert.equal(env.AUTOLOOP_PICK, 'ABC-1');
    assert.equal(env.AUTOLOOP_CONTEXT_DIR, '/context');
  }
  assert.equal(await recoverUsage(d, config, s, 'none'), false);
  assert.equal(await recoverUsage({ ...d, sessionOf: () => null }, config, s, 'forget'), false);
});

test('a rejected report is visible without blocking the next worker', async () => {
  const logs = [];
  const d = { ...deps(), log: s => logs.push(s), runLiaison: async () => ({ error: 'exit 1' }) };
  assert.equal(await recoverUsage(d, config, slot, 'forget'), false);
  assert.match(logs[0], /usage.*exit 1/);
});
