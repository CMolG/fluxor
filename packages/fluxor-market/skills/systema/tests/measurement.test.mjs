import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measurementCutoff, measureSweep, runInstrument } from '../scripts/lib/measurement.mjs';

const minute = 60_000;

test('the sweep budgets instruments at launch and mutation gets nine minutes after coverage and quality', async () => {
  let clock = 0;
  const calls = [];
  const run = (argv, { cutoff }) => { calls.push([argv[0], cutoff - clock]); };
  const full = 20 * minute;
  await measureSweep({
    tools: { run }, env: {}, config: {}, cutoff: full, onTip: true, now: () => clock,
    coverage: async (tools, minutes) => {
      assert.equal(minutes, 10);
      await tools.run(['coverage']);
      clock += 8 * minute;
      return { modules: [] };
    },
    quality: async (report, tools) => {
      await tools.run(['quality']);
      clock += 3 * minute;
      return report;
    },
    mutation: async (tools, minutes) => {
      assert.equal(minutes, 9);
      await tools.run(['mutation']);
      return null;
    },
  });
  assert.deepEqual(calls, [['coverage', 10 * minute], ['quality', 12 * minute], ['mutation', 9 * minute]]);
});

test('one and two minute requests leave positive time for measurement and cleanup', () => {
  for (const limit of [minute, 2 * minute]) {
    const cutoff = measurementCutoff({ deadline: limit, started: 0 });
    assert.ok(cutoff > 0 && cutoff < limit);
  }
  assert.equal(measurementCutoff({ deadline: 50 * minute, started: 0 }), 45 * minute);
});

test('a spent instrument is skipped before it starts', async () => {
  assert.deepEqual(await runInstrument(['should-not-spawn'], { cutoff: 100, now: () => 100 }),
    { ok: false, reason: 'budget' });
});
