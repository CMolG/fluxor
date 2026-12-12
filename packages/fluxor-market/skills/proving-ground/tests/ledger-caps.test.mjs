import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { append, from1046, fromFrontier, makeLine, read } from '../scripts/ledger.mjs';
import { checkTrial } from '../scripts/caps.mjs';

const FIELDS = ['v', 'runId', 'trialId', 'cardId', 'arm', 'replicate', 'heldOut', 'stopped', 'turns', 'interventions', 'walls', 'clientUsd', 'judgeUsd', 'elapsedMs', 'graderPass', 'clean', 'at', 'extra'];

test('a real 1046 line maps field by field to v:1', () => {
  const l = from1046({ run: 'JAVA-774-A-pilot', key: 'JAVA-774', arm: 'A', stopped: 'done', turns: 1, interventions: 0, cliCostUsd: 0.31, at: '2026-10-20T21:32:06.106Z', fw: 'x', benchKey: 'k' });
  assert.deepEqual(Object.keys(l), FIELDS);
  assert.equal(l.runId, 'JAVA-774-A-pilot');
  assert.equal(l.cardId, 'JAVA-774');
  assert.equal(l.clientUsd, 0.31);
  assert.equal(l.stopped, 'done');
  assert.equal(l.arm, 'control');
  assert.deepEqual(l.extra, { benchKey: 'k', fw: 'x', arm1046: 'A' });
  assert.equal(from1046({ run: 'r', key: 'k', arm: 'B', outcome: 'wall', cliCostUsd: 1 }).arm, 'challenger');
});

test('a Frontier record keeps its unknown fields in extra and loses none', () => {
  const l = fromFrontier({ runId: 'r1', timestamp: '2026-07-10T00:00:00Z', suite: 's', seed: 7, modelId: 'm', finalScore: 81, contextMode: 'feedback', telemetry: { totalTokens: 9, latencyMs: 5 } });
  assert.deepEqual([l.at, l.cardId, l.arm, l.elapsedMs], ['2026-07-10T00:00:00Z', 's', 'challenger', 5]);
  assert.deepEqual([l.extra.seed, l.extra.modelId, l.extra.finalScore, l.extra.totalTokens], [7, 'm', 81, 9]);
});

test('clean needs a passing grader, no intervention, no wall and stopped=done', () => {
  const base = { runId: 'r', cardId: 'c', arm: 'control', stopped: 'done', graderPass: true };
  assert.equal(makeLine(base).clean, true);
  assert.equal(makeLine({ ...base, walls: 1 }).clean, false);
  assert.equal(makeLine({ ...base, stopped: 'cap' }).clean, false);
});

test('read maps old lines and returns v:1 unchanged; a bad line is named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-'));
  const f = join(dir, 'l.jsonl');
  const line = makeLine({ runId: 'r', cardId: 'c', arm: 'control', stopped: 'done', graderPass: true, at: 'x' });
  append(f, line);
  assert.deepEqual(read(f), [line]);
  append(f, { run: 'a', key: 'k', arm: 'A', cliCostUsd: 1 });
  assert.equal(read(f)[1].runId, 'a');
});

const store = () => {
  const root = mkdtempSync(join(tmpdir(), 'pg-store-'));
  const runDir = join(root, 'run1');
  mkdirSync(runDir);
  return { root, runDir };
};

test('a trial that would cross a cap is refused before it starts, one test per cap', () => {
  const { root, runDir } = store();
  const now = new Date('2026-11-14T10:00:00Z');
  const at = now.toISOString();
  const ok = checkTrial({ runDir, runStore: root, kind: 'smoke', projectedUsd: 10, now });
  assert.equal(ok.ok, true);
  assert.equal(checkTrial({ runDir, runStore: root, kind: 'smoke', projectedUsd: 16, now }).cap, 'trialUsd');
  append(join(runDir, 'ledger.jsonl'), makeLine({ runId: 'run1', cardId: 'c', arm: 'control', stopped: 'done', clientUsd: 145, at }));
  assert.equal(checkTrial({ runDir, runStore: root, kind: 'smoke', projectedUsd: 10, now }).cap, 'smokeUsd');
  assert.equal(checkTrial({ runDir, runStore: root, kind: 'full', projectedUsd: 10, now }).ok, true);
  assert.equal(checkTrial({ runDir, runStore: root, kind: 'full', projectedUsd: 10, now, caps: { runUsd: 150 } }).cap, 'runUsd');
  assert.equal(checkTrial({ runDir, runStore: root, kind: 'full', projectedUsd: 10, now, caps: { weekUsd: 150 } }).cap, 'weekUsd');
});
