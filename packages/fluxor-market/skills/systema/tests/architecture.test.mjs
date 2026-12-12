import { test } from 'node:test';
import assert from 'node:assert/strict';
import { architectureDomain, countDeadExports, judgedModularity, parseRatchetDebt, parseTopology, readTopology } from '../scripts/lib/architecture.mjs';

const topology = parseTopology(JSON.stringify({ packages: 36, cycles: 0, violations: [] }));
const ratchet = parseRatchetDebt(JSON.stringify({ files: 100, debt: [{ file: 'a.ts', check: 'max-lines', count: 400 }, { file: 'b.ts', check: 'max-lines', count: 310 }] }));

test('measured sub-metrics come from the collectors and modularity stays null without a judge', () => {
  const d = architectureDomain({ topology, ratchet, deadExports: 3 });
  const by = Object.fromEntries(d.subMetrics.map((m) => [m.id, m]));
  assert.equal(by['pattern-layer'].value, 100);
  assert.equal(by.complexity.value, 98);
  assert.equal(by['code-health'].value, 95);
  assert.equal(by.modularity.value, null);
  assert.equal(by.modularity.source, 'judged');
  assert.deepEqual(d.modifiers, []);
});

test('violations cost 20 points each and cycles are reported as a counted modifier', () => {
  const bad = parseTopology(JSON.stringify({ packages: 3, cycles: 2, violations: ['CYCLE a -> b', 'LAYER x'] }));
  const d = architectureDomain({ topology: bad, ratchet, archunitGreen: true });
  assert.equal(d.subMetrics[0].value, 60);
  assert.deepEqual(d.modifiers, [{ id: 'package-cycle', count: 2 }, { id: 'archunit-green', count: 1 }]);
  assert.equal(d.insights[0].title, 'CYCLE a -> b');
});

test('the judged score is clamped and carries its evidence', () => {
  assert.deepEqual(judgedModularity({ score: 140, evidence: 'cohesive' }), { id: 'modularity', value: 100, source: 'judged', evidence: 'cohesive' });
  assert.equal(judgedModularity(null), null);
});

test('an empty tree measures nothing rather than 100, and insights point at the worst files', () => {
  const empty = architectureDomain({ topology, ratchet: parseRatchetDebt('{"files":0,"debt":[]}') });
  assert.equal(empty.subMetrics.find((m) => m.id === 'complexity').value, null);
  assert.equal(architectureDomain({ topology, ratchet }).insights[0].path, 'a.ts');
});

test('knip not run is unmeasured, not zero dead exports', () => {
  assert.equal(countDeadExports(null), null);
  assert.equal(countDeadExports('{"issues":[{"exports":[{},{}],"types":[{}]}]}'), 3);
});

test('a package cycle the topology names becomes a finding that names the chain', () => {
  const t = parseTopology(JSON.stringify({ packages: 3, cycles: 1, violations: ['CYCLE between workspace packages: @javadaba/account -> @javadaba/analytics -> @javadaba/account', 'LAYER x'] }));
  const d = architectureDomain({ topology: t, ratchet: parseRatchetDebt(JSON.stringify({ files: 10, debt: [] })) });
  assert.deepEqual(d.findings, [{
    id: 'architecture:cycle:@javadaba/account->@javadaba/analytics->@javadaba/account',
    title: 'Package cycle: @javadaba/account -> @javadaba/analytics -> @javadaba/account',
    path: 'packages/account/package.json',
    evidence: 'CYCLE between workspace packages: @javadaba/account -> @javadaba/analytics -> @javadaba/account',
  }]);
});

test('a topology command that fails or prints non-JSON leaves pattern-layer not measured with its reason, never 0 and never a crash', () => {
  const ratchet2 = parseRatchetDebt(JSON.stringify({ files: 10, debt: [] }));
  for (const run of [() => { throw new Error('python3 printed nothing'); }, () => 'usage: topology.py verify']) {
    const d = architectureDomain({ topology: readTopology(run), ratchet: ratchet2 });
    const m = d.subMetrics.find((x) => x.id === 'pattern-layer');
    assert.equal(m.value, null);
    assert.match(m.evidence, /^not measured: topology\.py verify --json failed/);
    assert.deepEqual(d.modifiers, []);
    assert.deepEqual(d.findings, []);
  }
});

test('complex functions and duplicated blocks of the same run lower complexity and code-health (formula 4)', () => {
  const by = (q) => Object.fromEntries(architectureDomain({ topology, ratchet, deadExports: 3, quality: q }).subMetrics.map((m) => [m.id, m]));
  const withQ = by({ complexFunctions: 10, duplicatedBlocks: 5 });
  assert.equal(withQ.complexity.value, 88);
  assert.equal(withQ['code-health'].value, 90);
  assert.match(withQ.complexity.evidence, /10 functions over the cognitive-complexity threshold/);
  assert.equal(by(null).complexity.value, 98);
  assert.match(by(null).complexity.evidence, /unmeasured/);
});
