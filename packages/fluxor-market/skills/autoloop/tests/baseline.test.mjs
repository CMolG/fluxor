import assert from 'node:assert/strict';
import { test } from 'node:test';

import { baselineDue, MAX_ATTEMPTS, outcomeOf, settle, stepBaseline } from '../scripts/lib/baseline.mjs';

const config = { baseline: { command: 'systema open' } };

test('a target with no baseline is due; no command, or a settled target, is not', () => {
  assert.equal(baselineDue(config, null, 'control/a'), 'systema open');
  assert.equal(baselineDue({}, null, 'control/a'), null);
  assert.equal(baselineDue(config, { target: 'control/a', status: 'done' }, 'control/a'), null);
  assert.equal(baselineDue(config, { target: 'control/a', status: 'skipped' }, 'control/a'), null);
  assert.equal(baselineDue(config, { target: 'control/a', status: 'failed', attempts: MAX_ATTEMPTS }, 'control/a'), null);
  assert.equal(baselineDue(config, { target: 'control/a', status: 'failed', attempts: 1 }, 'control/a'), 'systema open');
});

test('a new target starts over, whatever the last one did', () => {
  assert.equal(baselineDue(config, { target: 'control/a', status: 'done', attempts: 1 }, 'control/b'), 'systema open');
  assert.equal(settle({ target: 'control/a', attempts: 2 }, 'control/b', { status: 'failed' }, 5).attempts, 1);
});

test("the command's line decides done, skipped or failed", () => {
  assert.equal(outcomeOf({ stdout: JSON.stringify({ snapshot: { id: 's', status: 'COMPLETED' }, reused: true }) }).status, 'done');
  assert.equal(outcomeOf({ stdout: '{"skipped":"no token"}' }).status, 'skipped');
  assert.equal(outcomeOf({ stdout: '{"failed":"500"}' }).status, 'failed');
  assert.equal(outcomeOf({ stdout: '{"snapshot":{"status":"RUNNING"}}' }).status, 'failed');
  assert.equal(outcomeOf({ stdout: 'garbage' }).status, 'failed');
  assert.equal(outcomeOf({ error: 'exit 1' }).status, 'failed');
});

test('a poll runs the command once, then records its outcome without a second run', async () => {
  const runs = [];
  const deps = {
    log: () => {},
    runLiaison: (command, env) => {
      runs.push(env.AUTOLOOP_TARGET);
      return Promise.resolve({ stdout: JSON.stringify({ snapshot: { id: 's', status: 'COMPLETED' } }) });
    },
  };
  const ctx = { config };
  const state = { target: 'control/x' };
  assert.equal(stepBaseline(ctx, state, deps, 1, false), null);
  assert.deepEqual(runs, ['control/x']);
  assert.equal(stepBaseline(ctx, state, deps, 2, false), null); // in flight: no second run
  await new Promise((r) => setImmediate(r));
  const settled = stepBaseline(ctx, state, deps, 3, false);
  assert.equal(settled.status, 'done');
  assert.equal(stepBaseline(ctx, { ...state, baseline: settled }, deps, 4, false), settled);
  assert.deepEqual(runs, ['control/x']);
});
