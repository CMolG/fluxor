import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plant, runAgreement, runStability } from '../scripts/calibrate.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'pg-calt-'));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'a.test.js'), 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  writeFileSync(join(repo, 'a.test.js'), 'x\nassert.equal(1, 1);\nconst y = 2;\nconst z = 3;\n');
  git(repo, 'commit', '-qam', 'JAVA-1 work');
  const commit = git(repo, 'rev-parse', 'HEAD');
  const item = (n, label) => ({ cardId: `JAVA-${n}`, title: 't', commits: [commit], labels: [{ dimension: 'testing_rigor', label }] });
  const runDir = join(repo, 'run-ledger');
  mkdirSync(runDir, { recursive: true });
  return { repo, runDir, set: { items: [item(1, 'positive'), item(2, 'positive'), item(3, 'positive'), item(4, 'negative')] } };
}

const fakeJudge = (score, usd = 1) => async ({ cloneDir }) => ({ verdict: 'scored', level: Math.ceil(score / 20), score, citations: ['a.test.js'], judgeUsd: usd, cloneDir });
const ctxOf = (f, judgeFn, caps = {}) => ({ repo: f.repo, runId: 'r', runDir: f.runDir, runStore: f.runDir, caps, member: {}, panel: [], rubric: '', judgeFn });

test('plant changes a test file in the clone and reports its path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-plant-'));
  writeFileSync(join(dir, 'a.test.js'), 'assert.ok(1);\nconst b = 1;\n');
  assert.deepEqual(plant({ dir, files: ['a.test.js'] }, 'testing_rigor'), ['a.test.js']);
  assert.ok(!readFileSync(join(dir, 'a.test.js'), 'utf8').includes('assert'));
  assert.equal(plant({ dir, files: ['README.md'] }, 'testing_rigor'), null);
});

test('agreement judges each label once and writes the spend to the ledger', async () => {
  const f = fixture();
  const out = await runAgreement(ctxOf(f, fakeJudge(90)), f.set);
  assert.equal(out.testing_rigor.insufficient, true);
  assert.match(readFileSync(join(f.runDir, 'ledger.jsonl'), 'utf8'), /"judgeUsd":1/);
});

test('the calibration cap stops judging and records cap errors', async () => {
  const f = fixture();
  const out = await runAgreement(ctxOf(f, fakeJudge(90, 40), { calibrationUsd: 60 }), f.set);
  assert.equal(out.testing_rigor.errors, 2);
});

test('stability flags a planted regression the judge scores lower and cites', async () => {
  const f = fixture();
  let n = 0;
  const judgeFn = async ({ diff }) => { n += 1; return { verdict: 'scored', level: diff.includes('assert') ? 5 : 2, score: diff.includes('assert') ? 90 : 30, citations: ['a.test.js'], judgeUsd: 0.1 }; };
  const out = await runStability(ctxOf(f, judgeFn), f.set, ['testing_rigor']);
  assert.equal(out.testing_rigor.flagged, true);
  assert.ok(n >= 18);
});

test("plant skips a file the judged tip no longer has", () => {
  const dir = mkdtempSync(join(tmpdir(), "pg-plant-"));
  assert.equal(plant({ dir, files: ["gone.test.js"] }, "testing_rigor"), null);
});
