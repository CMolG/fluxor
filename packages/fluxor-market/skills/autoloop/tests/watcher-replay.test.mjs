// Replays the WSL probe cycles of the machine's 2026-11-15 watcher.log through the ladder.
// The fixture keeps only `{at, wsl}`, the one input `wsl-hung` reads: 1,093 cycles, 09:43Z to 07:01Z next day.
// The 15:12 and 21:00 failure runs end in the log only because the old ladder shut WSL down; the 17:42 and
// 20:33 ones ended by themselves, at most 235 s after their first failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initial, step } from '../scripts/lib/watcher/ladder.mjs';

const cycles = readFileSync(new URL('./fixtures/watcher-2026-11-15.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));

/** The `at` of every incident the ladder opens; a rung that ran is answered ok on the next cycle. */
function replay(cfg) {
  let state = initial();
  let afterRung;
  const opened = [];
  for (const { at, wsl } of cycles) {
    const r = step(state, { wsl, docker: true, devApi: true, loopStalled: false, afterRung }, Date.parse(at), cfg);
    state = r.state;
    afterRung = r.actions.some((a) => a.type === 'rung') ? { ok: true } : undefined;
    if (r.actions.some((a) => a.type === 'notify' && a.phase === 'open')) opened.push(at.slice(11, 19));
  }
  return opened;
}

test('the fixture is the whole day: 1,093 cycles, 69 failed probes', () => {
  assert.equal(cycles.length, 1093);
  assert.equal(cycles.filter((c) => !c.wsl).length, 69);
});

// The deployed watcher reopened 21:03:23, under 30 minutes after the 20:33 incident closed, so the replay
// uses a 25-minute cooldown: the cooldown is not what this card changes.
test('the old ladder (3 failed probes, no window) opens exactly the four incidents of the day', () => {
  assert.deepEqual(replay({ wslHungMinutes: 0, wslHungMinutesUnderLoad: 0, cooldownMinutes: 25 }), ['15:14:52', '17:42:52', '20:33:36', '21:03:23']);
});

test('the time-based ladder opens none of them: the longest run was 393 s, the window is 10 minutes', () => {
  assert.deepEqual(replay({}), []);
});
