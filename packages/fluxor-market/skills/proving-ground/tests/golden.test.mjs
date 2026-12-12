import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cardSeal, checkIndex, cloneHoldsGolden, goldenDenyRules, sealOf } from '../scripts/golden-lib.mjs';
import { sealIndex, verifyCard } from '../scripts/golden.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
const tmp = () => mkdtempSync(join(tmpdir(), 'pg-golden-'));

function writeCard(dir, id, { grader = 'ok', hidden = 'x' } = {}) {
  const d = join(dir, id);
  mkdirSync(join(d, 'hidden'), { recursive: true });
  writeFileSync(join(d, 'golden.json'), JSON.stringify({ id, sourceKey: 'JAVA-1', baseCommit: 'abc', resultCommits: [], grader: 'stated-only' }));
  writeFileSync(join(d, 'card.md'), '# card\n');
  writeFileSync(join(d, 'grader.mjs'), `export const commands = ['${grader}'];\n`);
  writeFileSync(join(d, 'hidden', 'a.txt'), hidden);
  return d;
}

const idx = (cards) => ({ cards });
const mk = (id, o = {}) => ({ id, revision: 1, grader: 'stated-only', heldOut: false, smoke: false, mix: {}, ...o });
function soundRevision1() {
  return Array.from({ length: 12 }, (_, i) => mk(`G-${i}`, { heldOut: i < 3, smoke: i >= 3 && i < 9, mix: { ui: i === 3 || i === 4, underSpecified: i === 5 } }));
}

test('the seal is stable under reordering and changes when any held-out file changes', () => {
  const dir = tmp();
  const a = cardSeal(writeCard(dir, 'G-1'));
  const b = cardSeal(writeCard(dir, 'G-2'));
  assert.equal(sealOf([a, b]), sealOf([b, a]));
  const changed = cardSeal(writeCard(dir, 'G-2', { hidden: 'y' }));
  assert.notEqual(sealOf([a, b]), sealOf([a, changed]));
  assert.notEqual(sealOf([a, b]), sealOf([a, b], 'archivehash'));
});

test('sealIndex hashes only the held-out cards', () => {
  const dir = tmp();
  writeCard(dir, 'G-1');
  writeCard(dir, 'G-2');
  writeFileSync(join(dir, 'index.json'), JSON.stringify(idx([mk('G-1', { heldOut: true }), mk('G-2')])));
  const before = sealIndex({ dir });
  writeFileSync(join(dir, 'G-2', 'card.md'), 'changed');
  assert.equal(sealIndex({ dir }), before);
  writeFileSync(join(dir, 'G-1', 'card.md'), 'changed');
  assert.notEqual(sealIndex({ dir }), before);
});

test('the index accepts a sound revision and rejects a held-out card in smoke or a low mix', () => {
  assert.deepEqual(checkIndex(idx(soundRevision1())), []);
  const smokeHeld = soundRevision1();
  smokeHeld[0].smoke = true;
  assert.ok(checkIndex(idx(smokeHeld)).some((p) => p.includes('held-out and in the smoke')));
  const lowMix = soundRevision1().map((c) => ({ ...c, mix: {} }));
  const problems = checkIndex(idx(lowMix));
  assert.ok(problems.some((p) => p.includes('UI')));
  assert.ok(problems.some((p) => p.includes('under-specified')));
});

test('verify: red at base and green at result passes; green at base fails', async () => {
  const repo = tmp();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'f.txt'), 'old\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'f.txt'), 'new\n');
  git(repo, 'commit', '-qam', 'result');
  const result = git(repo, 'rev-parse', 'HEAD');
  const dir = tmp();
  const d = writeCard(dir, 'G-1', { grader: 'grep -q new f.txt' });
  const rec = { id: 'G-1', sourceKey: 'JAVA-1', baseCommit: base, resultCommits: [result], grader: 'stated-only' };
  writeFileSync(join(d, 'golden.json'), JSON.stringify(rec));
  assert.equal((await verifyCard({ cardDir: d, repo })).ok, true);
  const always = writeCard(dir, 'G-2', { grader: 'true' });
  writeFileSync(join(always, 'golden.json'), JSON.stringify({ ...rec, id: 'G-2' }));
  const r = await verifyCard({ cardDir: always, repo });
  assert.equal(r.ok, false);
  assert.equal(r.red, false);
  cpSync(d, join(dir, 'copy'), { recursive: true });
});

test('a judge-only card is skipped by verify', async () => {
  const dir = tmp();
  const d = writeCard(dir, 'G-3');
  writeFileSync(join(d, 'golden.json'), JSON.stringify({ id: 'G-3', grader: 'judge-only' }));
  assert.equal((await verifyCard({ cardDir: d, repo: dir })).skipped, 'judge-only');
});

test('a trial clone holds no golden file and the arm config denies the held-out store', () => {
  const clone = tmp();
  assert.equal(cloneHoldsGolden(clone), false);
  mkdirSync(join(clone, '.harness', 'golden'), { recursive: true });
  assert.equal(cloneHoldsGolden(clone), true);
  const deny = goldenDenyRules('/home/u');
  assert.ok(deny.includes('Read(/home/u/proving-ground/heldout/**)'));
  assert.ok(deny.includes('Read(.harness/golden/**)'));
});
