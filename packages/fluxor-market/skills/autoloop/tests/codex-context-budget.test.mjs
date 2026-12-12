import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor } from '../scripts/lib/launchers/codex.mjs';

const author = { run: { authorWindow: { key: 'PX-1' } } };
const held = { args: [], env: {} };
const ctx = (args = [], historyTokens = 32_000) => ({
  config: {
    codex: { args, local: { args: [] } },
    contextEconomy: { authorWindow: { historyTokens } },
  },
});

describe('Codex author history window', () => {
  test('requests native auto-compaction at the configured history threshold', () => {
    const plan = planFor('codex')(ctx(), author, {}, held);
    assert.deepEqual(plan.args.slice(0, 4), [
      '-c', 'model_auto_compact_token_limit=32000',
      '-c', 'model_auto_compact_token_limit_scope="body_after_prefix"',
    ]);
  });

  test('reviewers and ordinary sessions keep the configured client defaults', () => {
    for (const run of [undefined, {}, { role: 'reviewer' }, { role: 'planner', provider: 'codex' }]) {
      const flags = planFor('codex')(ctx(), { run }, {}, held).args;
      assert.deepEqual(flags.filter(arg => arg.startsWith('model_auto_compact_')), []);
    }
  });

  test('does not inject invalid thresholds', () => {
    for (const n of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '32000']) {
      assert.equal(planFor('codex')(ctx([], n), author, {}, held).args.some((arg) => String(arg).startsWith('model_auto_compact_token_limit=')), false);
    }
  });

  test('keeps an explicit user config override authoritative', () => {
    for (const args of [
      ['-c', 'model_auto_compact_token_limit=64000'],
      ['--config', 'model_auto_compact_token_limit=48000'],
      ['--config=model_auto_compact_token_limit=40000'],
      ['-cmodel_auto_compact_token_limit=24000'],
    ]) {
      const plan = planFor('codex')(ctx(args), author, {}, held);
      assert.equal(plan.args.some((arg) => String(arg).startsWith('model_auto_compact_token_limit=32000')), false);
    }
  });

  test('preserves an explicit user compaction scope', () => {
    const plan = planFor('codex')(ctx(['--config=model_auto_compact_token_limit_scope="total"']), author, {}, held);
    assert.ok(plan.args.includes('model_auto_compact_token_limit=32000'));
    assert.ok(!plan.args.includes('model_auto_compact_token_limit_scope="body_after_prefix"'));
  });

  test('does not alter local-model launches', () => {
    assert.deepEqual(planFor('local')(ctx(), author, {}, held).args, [
      '--dangerously-bypass-approvals-and-sandbox',
    ]);
  });
});
