// Run on demand with node --test skills/autoloop/tests/env-down.timed.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { envDown } from '../scripts/lib/env-down.mjs';

test('a preflight that never answers returns at its deadline', async () => {
  const config = { preflight: { command: 'check' } };
  const down = await envDown({}, { config, now: 0, run: () => new Promise(() => {}), timeoutMs: 5 });
  assert.deepEqual(down, []);
});
