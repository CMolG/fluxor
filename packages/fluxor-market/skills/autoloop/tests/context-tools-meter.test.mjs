// The on-demand meter: what the session's own transcript says about its context now, never a guess.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meterFromText, rolloutPath } from '../scripts/lib/context-tools-meter.mjs';

const j = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n');

describe('claude transcript', () => {
  const text = j(
    { type: 'user', timestamp: '2026-12-10T10:00:00Z', message: { role: 'user', content: 'go' } },
    { type: 'assistant', timestamp: '2026-12-10T10:01:00Z', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 10, cache_creation_input_tokens: 5000, cache_read_input_tokens: 1000, output_tokens: 200 } } },
    // the same message streamed twice must count once
    { type: 'assistant', timestamp: '2026-12-10T10:01:01Z', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 10, cache_creation_input_tokens: 5000, cache_read_input_tokens: 1000, output_tokens: 250 } } },
    { type: 'assistant', timestamp: '2026-12-10T10:05:00Z', message: { id: 'm2', role: 'assistant', usage: { input_tokens: 4, cache_creation_input_tokens: 300, cache_read_input_tokens: 6000, output_tokens: 100 } } },
  );
  test('current input is the last turn, fresh excludes cache reads, output sums distinct messages', () => {
    const m = meterFromText(text, { client: 'claude' });
    assert.equal(m.current.input, 4 + 300 + 6000);
    assert.equal(m.current.cached, 6000);
    assert.equal(m.current.fresh, 304);
    assert.equal(m.output, 250 + 100);
    assert.equal(m.turns, 2);
    assert.equal(m.elapsedSeconds, 300);
  });
  test('cost is reported only when the transcript states it', () => {
    assert.equal(meterFromText(text, { client: 'claude' }).costUSD, null);
    const withCost = text + '\n' + j({ type: 'cost-state', totalCostUSD: 1.234, timestamp: '2026-12-10T10:05:01Z' });
    assert.equal(meterFromText(withCost, { client: 'claude' }).costUSD, 1.234);
  });
  test('an empty or garbled transcript is an explicit unknown, not zeros', () => {
    const m = meterFromText('garbage\n{', { client: 'claude' });
    assert.equal(m.known, false);
    assert.equal(m.current, null);
  });
  test('elapsed uses now when given, and the window when the client reports one', () => {
    const m = meterFromText(text, { client: 'claude', now: Date.parse('2026-12-10T10:10:00Z') });
    assert.equal(m.elapsedSeconds, 600);
  });
});

describe('codex rollout', () => {
  const ev = (ts, info) => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info } });
  const text = j(
    { timestamp: '2026-12-10T10:00:00Z', type: 'session_meta', payload: { id: 't1' } },
    ev('2026-12-10T10:01:00Z', { total_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50, total_tokens: 1050 }, last_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 }, model_context_window: 200000 }),
    ev('2026-12-10T10:03:00Z', { total_token_usage: { input_tokens: 3000, cached_input_tokens: 2500, output_tokens: 180, total_tokens: 3180 }, last_token_usage: { input_tokens: 2000, cached_input_tokens: 2100, output_tokens: 130 }, model_context_window: 200000 }),
    ev('2026-12-10T10:03:01Z', null),
  );
  test('current input comes from the last usage, cached is split out of it, output is the running total', () => {
    const m = meterFromText(text, { client: 'codex' });
    assert.equal(m.current.input, 2000);
    assert.equal(m.current.cached, 2000, 'cached never exceeds input');
    assert.equal(m.current.fresh, 0);
    assert.equal(m.output, 180);
    assert.equal(m.window, 200000);
    assert.equal(m.costUSD, null, 'codex rollouts carry no price');
    assert.equal(m.elapsedSeconds, 181);
  });
});

describe('finding the transcript', () => {
  test('a codex rollout is found by thread under CODEX_HOME, reusing the launcher\'s finder', () => {
    const home = mkdtempSync(join(tmpdir(), 'ctx-meter-'));
    const dir = join(home, 'sessions/2026/12/10');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'rollout-2026-12-10T10-00-00-abc-123.jsonl');
    writeFileSync(file, '{}');
    assert.equal(rolloutPath('abc-123', home), file);
    assert.equal(rolloutPath('nope', home), null);
  });
});
