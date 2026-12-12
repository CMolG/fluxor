import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPrompt, extractJson, judge, parseStream } from '../scripts/judge.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'pg-judge-'));
const GOOD = { v: 1, dimension: 'clean_code', verdict: 'scored', level: 4, score: 72, citations: ['a.ts'], rationale: 'r' };

/** A stub `claude`: prints stream-json whose result text comes from PG_STUB (a JSON list consumed one call at a time). */
function stub(dir) {
  const bin = join(dir, 'claude-stub.mjs');
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const mode = JSON.parse(process.env.PG_STUB);
const f = process.env.PG_STUB_COUNT;
const n = existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0;
writeFileSync(f, String(n + 1));
const step = mode[Math.min(n, mode.length - 1)];
if (step === 'exit') { process.stderr.write('boom'); process.exit(3); }
if (step === 'hang') setTimeout(() => {}, 60000);
else { process.stdout.write(JSON.stringify({ type: 'result', result: step, total_cost_usd: 0.05, usage: { output_tokens: 300 } }) + '\\n'); }
process.stdin.resume();
`);
  chmodSync(bin, 0o755);
  return bin;
}

function setup(steps) {
  const dir = tmp();
  const clone = join(dir, 'clone');
  mkdirSync(clone);
  writeFileSync(join(clone, 'a.ts'), 'x');
  const runDir = join(dir, 'run');
  mkdirSync(runDir);
  process.env.PG_CLAUDE_BIN = stub(dir);
  process.env.PG_STUB = JSON.stringify(steps);
  process.env.PG_STUB_COUNT = join(dir, 'count');
  return { dir, clone, runDir, runStore: dir };
}

const call = (s, extra = {}) => judge({ runId: 'r', trialId: 'G-1.control.1', dimension: 'clean_code', member: { model: 'm', effort: 'high' }, cloneDir: s.clone, runDir: s.runDir, runStore: s.runStore, rubric: 'rb', cardText: 'card', diff: 'd', diffLines: 10, outputTokens: 99, timeoutMs: 3000, ...extra });
const lines = (s) => readFileSync(join(s.runDir, 'judge.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a valid output is a scored record with usage, diff size and tokens', async () => {
  const s = setup([JSON.stringify(GOOD)]);
  const rec = await call(s);
  assert.equal(rec.verdict, 'scored');
  assert.equal(rec.score, 72);
  assert.equal(rec.judgeUsd, 0.05);
  assert.equal(rec.judgeOutputTokens, 300);
  assert.equal(rec.diffLines, 10);
  assert.equal(rec.malformedRetry, false);
  assert.equal(lines(s).length, 1);
});

test('malformed then valid scores with malformedRetry true', async () => {
  const s = setup(['not json at all', `\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``]);
  const rec = await call(s);
  assert.equal(rec.verdict, 'scored');
  assert.equal(rec.malformedRetry, true);
  assert.equal(rec.judgeUsd, 0.1);
});

test('malformed twice is an error record with score null and malformedRetry true', async () => {
  const s = setup(['nope']);
  const rec = await call(s);
  assert.equal(rec.verdict, 'error');
  assert.equal(rec.score, null);
  assert.equal(rec.error.kind, 'malformed');
  assert.equal(rec.malformedRetry, true);
  assert.equal(lines(s)[0].score, null);
});

test('a citation outside the clone is malformed', async () => {
  const s = setup([JSON.stringify({ ...GOOD, citations: ['../x'] })]);
  assert.equal((await call(s)).error.kind, 'malformed');
});

test('a timeout is an error with no retry', async () => {
  const s = setup(['hang']);
  const rec = await call(s, { timeoutMs: 400 });
  assert.equal(rec.error.kind, 'timeout');
  assert.equal(rec.score, null);
  assert.equal(readFileSync(process.env.PG_STUB_COUNT, 'utf8'), '1');
});

test('a non-zero exit is an error of kind cli', async () => {
  const s = setup(['exit']);
  const rec = await call(s);
  assert.equal(rec.error.kind, 'cli');
  assert.match(rec.error.message, /exit 3/);
});

test('the cap refuses before any judgment and the stub never runs', async () => {
  const s = setup([JSON.stringify(GOOD)]);
  const rec = await call(s, { caps: { trialUsd: 0.01 } });
  assert.equal(rec.error.kind, 'cap');
  assert.equal(rec.score, null);
  assert.throws(() => readFileSync(process.env.PG_STUB_COUNT, 'utf8'));
});

test('an empty diff is still judged and the prompt says so', async () => {
  assert.match(buildPrompt({ dimension: 'd', rubric: 'r', cardText: 'c', diff: '' }), /empty diff/);
  const s = setup([JSON.stringify(GOOD)]);
  assert.equal((await call(s, { diff: '' })).verdict, 'scored');
});

test('stream and json extraction', () => {
  assert.equal(parseStream('garbage\n{"type":"result","result":"x","total_cost_usd":0.2,"usage":{"output_tokens":5}}').usd, 0.2);
  assert.deepEqual(extractJson('here: {"a":1} done'), { a: 1 });
  assert.equal(extractJson('no braces'), null);
});
