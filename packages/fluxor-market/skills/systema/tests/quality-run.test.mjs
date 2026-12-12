// The runner behind duplication, complexity and debt, with fakes for the processes (JAVA-1612).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FINDING_CAP, mergeQuality, quality, sourceLines } from '../scripts/lib/quality-run.mjs';

const MODULES = ['packages/a', 'javadaba-api/m'];
const JSCPD = JSON.stringify({ duplicates: [{ lines: 8, fragment: 'x', firstFile: { name: 'packages/a/x.ts', start: 1, end: 8 }, secondFile: { name: 'packages/a/y.ts', start: 1, end: 8 } }] });
const SONAR = JSON.stringify([{ file: 'packages/a/x.ts', messages: [{ message: 'from 20 to the 15 allowed', line: 3, name: 'go' }] }]);

const fakes = ({ failing = [] } = {}) => {
  const files = { '/t/jscpd/jscpd-report.json': JSCPD, '/t/sonarjs/out.json': SONAR };
  return {
    run: async (argv) => ({ ok: !failing.some((f) => argv.join(' ').includes(f)) }),
    read: (f) => files[f] ?? null,
    write: () => {},
    tmp: '/t', root: '/r', modulePaths: MODULES, javaModules: ['javadaba-api/m'],
    sources: () => [{ file: 'packages/a/x.ts', lines: 100 }],
  };
};

test('a missing or failed instrument is not measured with its reason, never zero findings', async () => {
  const q = await quality({ ...fakes({ failing: ['mvnw'] }), ratchetText: null });
  assert.equal(q.instruments['complexity-java'].measured, false);
  assert.match(q.instruments['complexity-java'].reason, /PMD/);
  assert.equal(q.instruments.ratchet.measured, false);
  assert.equal(q.instruments['dead-export'].measured, false);
});

test('findings of every instrument carry debt and a module sums them', async () => {
  const q = await quality({ ...fakes(), ratchetText: '{"debt":[]}' });
  assert.ok(q.findings.length > 0);
  assert.ok(q.findings.every((f) => typeof f.debtMinutes === 'number'));
});

test('findings past the cap are counted, not sent', async () => {
  const debt = Array.from({ length: FINDING_CAP + 3 }, (_, i) => ({ file: `packages/a/f${i}.ts`, check: 'max-lines' }));
  const q = await quality({ ...fakes(), ratchetText: JSON.stringify({ debt }) });
  assert.equal(q.truncated.ratchet, 3);
  assert.equal(q.findings.filter((f) => f.kind === 'ratchet').length, FINDING_CAP);
});

test('merging adds findings, instruments and each module duplication', async () => {
  const q = await quality({ ...fakes(), ratchetText: '{"debt":[]}' });
  const merged = mergeQuality({ version: 1, modules: [{ path: 'packages/a' }, { path: 'packages/z' }] }, q);
  assert.equal(merged.modules[0].duplication.totalLines, 100);
  assert.equal(merged.modules[1].duplication, undefined);
  assert.equal(merged.findings, q.findings);
});

test('source lines skip tests, generated and build output', () => {
  const read = () => 'a\nb\nc';
  const rows = sourceLines({ files: ['p/a.ts', 'p/a.test.ts', 'p/e2e/x.ts', 'p/dist/x.ts', 'p/B.java', 'p/c.css'], read });
  assert.deepEqual(rows.map((r) => r.file), ['p/a.ts', 'p/B.java']);
});
