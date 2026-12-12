// Micro-sweeps: counted from the transcript, closed at a checkpoint boundary, relaunched on the same run.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { completesCheckpoint, microSweepDue, microSweepEnv, sweepProgress } from '../scripts/lib/micro-sweep.mjs';
import { microSweepHook } from '../scripts/micro-sweep.mjs';

const assistant = (context, blocks = []) => JSON.stringify({ message: { role: 'assistant', usage: { input_tokens: 10, cache_read_input_tokens: context - 10, cache_creation_input_tokens: 0 }, content: blocks } });
const complete = (id) => ({ type: 'tool_use', id, name: 'mcp__officium__query', input: { operation: 'cards.setCheckpoint', params: { state: 'completed' } } });
const result = (id, isError = false) => JSON.stringify({ message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } });

describe('counting a sweep', () => {
  test('a completed checkpoint is the dispatcher call or the per-operation tool, nothing else', () => {
    assert.equal(completesCheckpoint('mcp__officium__query', { operation: 'cards.setCheckpoint', params: { state: 'completed' } }), true);
    assert.equal(completesCheckpoint('mcp__officium__cards_setCheckpoint', { state: 'completed' }), true);
    assert.equal(completesCheckpoint('mcp__officium__cards_setCheckpoint', { state: 'in_progress' }), false);
    assert.equal(completesCheckpoint('mcp__officium__query', { operation: 'cards.move', params: { state: 'completed' } }), false);
  });

  test('completions are counted once, failed calls are not, and growth is last context minus first', () => {
    const t = [assistant(40_000), assistant(50_000, [complete('a')]), result('a'), assistant(70_000, [complete('b')]), result('b', true), assistant(95_000)].join('\n');
    assert.deepEqual(sweepProgress(t), { completed: 1, growth: 55_000 });
    assert.deepEqual(sweepProgress(t, 'c'), { completed: 2, growth: 55_000 }, 'the call the hook runs after counts');
  });

  test('both limits: three checkpoints, or the token growth once one is built', () => {
    assert.equal(microSweepDue({ completed: 3, growth: 0 }), 'checkpoints');
    assert.equal(microSweepDue({ completed: 2, growth: 59_999 }), null);
    assert.equal(microSweepDue({ completed: 1, growth: 60_000 }), 'tokens');
    assert.equal(microSweepDue({ completed: 0, growth: 200_000 }), null, 'never mid-first-checkpoint');
    assert.equal(microSweepDue({ completed: 2, growth: 0 }, { checkpoints: 2 }), 'checkpoints');
  });
});

describe('the hook and the launch environment', () => {
  const env = { AUTOLOOP_MICRO_SWEEP: '{"checkpoints":3,"tokens":60000}', AUTOLOOP_RUN_MODEL: 'claude-sonnet-5-5', AUTOLOOP_RUN_EFFORT: 'high' };
  const payload = (transcript) => ({ tool_name: 'mcp__officium__cards_setCheckpoint', tool_input: { state: 'completed' }, tool_use_id: 'z', transcript_path: '/t.jsonl', cwd: '/wt', transcript });
  const fsFor = (transcript, written) => ({ readFileSync: () => transcript, writeFileSync: (p, v) => written.set(p, v), mkdirSync: () => {} });

  test('at the limit it writes the relaunch marker for the same run and stops the turn', () => {
    const written = new Map();
    const t = [assistant(1000, [complete('a')]), result('a'), assistant(2000, [complete('b')]), result('b')].join('\n');
    const out = microSweepHook(payload(t), env, fsFor(t, written));
    assert.equal(out.continue, false);
    assert.match(out.stopReason, /micro-sweep: 3 checkpoints built/);
    const marker = JSON.parse(written.get('/wt/.claude/autoloop.relaunch'));
    assert.deepEqual([marker.model, marker.effort, marker.reason, marker.limit], ['claude-sonnet-5-5', 'high', 'micro-sweep', 'checkpoints']);
  });

  test('below the limit, outside a loop, or on another call it leaves the session working', () => {
    const t = assistant(1000, [complete('a')]);
    assert.equal(microSweepHook(payload(t), env, fsFor(t, new Map())), null);
    assert.equal(microSweepHook(payload(t), {}, fsFor(t, new Map())), null);
    assert.equal(microSweepHook({ ...payload(t), tool_input: { state: 'in_progress' } }, env, fsFor(t, new Map())), null);
  });

  test('the limits ride only on a sweep of a role they apply to', () => {
    const config = { microSweep: { checkpoints: 2 } };
    const sweep = { siblings: ['PROJ-2', 'PROJ-3'] };
    assert.deepEqual(JSON.parse(microSweepEnv(config, { role: 'core-implementer' }, sweep).AUTOLOOP_MICRO_SWEEP), { checkpoints: 2, tokens: 60_000 });
    assert.deepEqual(microSweepEnv(config, { role: 'code-reviewer' }, sweep), {});
    assert.deepEqual(microSweepEnv(config, { role: 'core-implementer' }, { siblings: [] }), {});
    assert.deepEqual(microSweepEnv({}, { role: 'core-implementer' }, sweep), {});
  });
});
