import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate, DEFAULT_PANEL, pairwise, panelHash, requireCalibration } from '../scripts/panel.mjs';

const s = (score, level) => ({ verdict: 'scored', score, level });
const u = { verdict: 'unknown' };
const e = { verdict: 'error' };

test('the aggregate is the median of the scored members', () => {
  assert.equal(aggregate([s(60, 3), s(80, 4), s(90, 5)]).score, 80);
  assert.equal(aggregate([s(60, 3), s(80, 4)]).score, 70);
  assert.equal(aggregate([s(72, 4)]).level, 4);
});

test('unknown wins when most members say unknown', () => {
  assert.equal(aggregate([u, u, s(80, 4)]).verdict, 'unknown');
  assert.equal(aggregate([u, s(80, 4), s(60, 3)]).verdict, 'scored');
});

test('all members erroring is an error, never 0; a member error is ignored when another scored', () => {
  const all = aggregate([e, e]);
  assert.equal(all.verdict, 'error');
  assert.equal(all.score, null);
  assert.equal(aggregate([e, s(70, 4)]).score, 70);
});

test('the panel hash is stable and changes with the members', () => {
  assert.equal(panelHash(), panelHash(DEFAULT_PANEL));
  assert.notEqual(panelHash(), panelHash([{ model: 'claude-haiku-5-5', effort: 'low' }]));
  assert.equal(panelHash([{ model: 'a', effort: 'b' }]), panelHash([{ effort: 'b', model: 'a' }]));
});

test('a panel with no calibration file is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-cal-'));
  assert.throws(() => requireCalibration(dir, DEFAULT_PANEL), /no calibration file/);
  writeFileSync(join(dir, `${panelHash(DEFAULT_PANEL)}.json`), JSON.stringify({ version: 'x' }));
  assert.equal(requireCalibration(dir, DEFAULT_PANEL).version, 'x');
});

test('pairwise: agreement in both orders stands, a flip is a tie', () => {
  assert.equal(pairwise('challenger', 'challenger'), 'challenger');
  assert.equal(pairwise('control', 'challenger'), 'tie');
  assert.equal(pairwise('tie', 'control'), 'tie');
});
