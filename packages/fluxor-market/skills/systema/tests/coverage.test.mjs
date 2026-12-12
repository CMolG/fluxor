import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { collect, figure, mergeE2e, moduleRow, parseJacocoCsv, parseJacocoXml, parseLcov, parseVitestSummary, plan, repoKeys, totals, unionLines } from '../scripts/lib/coverage.mjs';

const CSV = `GROUP,PACKAGE,CLASS,INSTRUCTION_MISSED,INSTRUCTION_COVERED,BRANCH_MISSED,BRANCH_COVERED,LINE_MISSED,LINE_COVERED,COMPLEXITY_MISSED,COMPLEXITY_COVERED,METHOD_MISSED,METHOD_COVERED
m,p,A,1,9,1,3,2,8,0,1,0,1
m,p,B,4,0,2,0,5,0,1,0,1,0`;

describe('the parsers', () => {
  it('sums a JaCoCo csv per module', () => {
    assert.deepEqual(parseJacocoCsv(CSV), { lines: { covered: 8, total: 15 }, branches: { covered: 3, total: 6 } });
  });
  it('reads the total of a v8 json-summary', () => {
    const text = JSON.stringify({ total: { lines: { total: 20, covered: 15 }, branches: { total: 4, covered: 1 } } });
    assert.deepEqual(parseVitestSummary(text), { lines: { covered: 15, total: 20 }, branches: { covered: 1, total: 4 } });
  });
  it('sums the LF/LH/BRF/BRH of an lcov file', () => {
    const lcov = 'SF:a.js\nLF:10\nLH:7\nBRF:2\nBRH:1\nend_of_record\nSF:b.js\nLF:5\nLH:5\nBRF:0\nBRH:0\nend_of_record';
    const { lines, branches } = parseLcov(lcov);
    assert.deepEqual({ lines, branches }, { lines: { covered: 12, total: 15 }, branches: { covered: 1, total: 2 } });
  });
  it('keeps the line sets of an lcov file per source', () => {
    const { files } = parseLcov('SF:a.js\nDA:1,3\nDA:2,0\nDA:5,1\nLF:3\nLH:2\nend_of_record');
    assert.deepEqual(files, { 'a.js': { covered: [1, 5], total: [1, 2, 5] } });
  });
  it('reads the line sets of a JaCoCo xml', () => {
    const xml = '<report><package name="p"><sourcefile name="A.java"><line nr="3" mi="0" ci="2"/><line nr="4" mi="1" ci="0"/></sourcefile></package></report>';
    assert.deepEqual(parseJacocoXml(xml).files, { 'p/A.java': { covered: [3], total: [3, 4] } });
  });
});

describe('repo-relative keys', () => {
  const one = { covered: [1], total: [1, 2] };
  it('prefixes a relative key, strips the root of an absolute one and normalises separators', () => {
    const keyed = repoKeys({ 'src/a.ts': one, '/repo/packages/ui/src/b.ts': one, './c.ts': one, 'C:\\x\\d.ts': one }, { prefix: 'packages/ui/', root: '/repo' });
    assert.deepEqual(Object.keys(keyed), ['packages/ui/src/a.ts', 'packages/ui/src/b.ts', 'packages/ui/c.ts', 'C:/x/d.ts']);
  });
  it('gives a JaCoCo package key and a vitest key the same spelling as an e2e producer (one source, one key)', () => {
    const java = repoKeys(parseJacocoXml('<report><package name="com/x"><sourcefile name="Foo.java"><line nr="1" mi="0" ci="1"/></sourcefile></package></report>').files, { prefix: 'javadaba-api/m/src/main/java/' });
    assert.deepEqual(Object.keys(java), ['javadaba-api/m/src/main/java/com/x/Foo.java']);
    assert.deepEqual(figure(unionLines(java, { 'javadaba-api/m/src/main/java/com/x/Foo.java': { covered: [1], total: [1] } })), { covered: 1, total: 1 });
  });
});

describe('the e2e union', () => {
  const set = (covered, total) => ({ covered, total });
  it('counts an overlapping line once and adds an e2e-only file', () => {
    const files = unionLines({ 'a.ts': set([1, 2], [1, 2, 3]) }, { 'a.ts': set([2, 3], [2, 3, 4]), 'b.ts': set([1], [1, 2]) });
    assert.deepEqual(figure(files), { covered: 4, total: 6 });
  });
  it('is empty for empty input', () => assert.deepEqual(figure(unionLines()), { covered: 0, total: 0 }));
  const unitRow = { path: 'a', measured: true, contentKey: 'k', lines: { covered: 2, total: 3 }, branches: { covered: 0, total: 0 } };
  const unitSets = { k: { 'a.ts': set([1, 2], [1, 2, 3]) } };
  it('combines both sides, and says so', () => {
    const r = mergeE2e({ modules: [unitRow] }, [{ path: 'a', files: { 'a.ts': set([3], [3]) } }], unitSets);
    assert.deepEqual(r.modules[0].combined, { lines: { covered: 3, total: 3 } });
    assert.equal(r.modules[0].combinedSource, 'both');
    assert.deepEqual(r.modules[0].e2e, { lines: { covered: 1, total: 1 } });
  });
  it('reports a unit-only module as unit, and an e2e-only module as e2e', () => {
    const r = mergeE2e({ modules: [unitRow, { path: 'b', measured: false, reason: 'no report' }] }, [{ path: 'b', files: { 'b.ts': set([1], [1, 2]) } }], unitSets);
    assert.equal(r.modules[0].combinedSource, 'unit');
    assert.deepEqual(r.modules[0].combined, { lines: unitRow.lines });
    assert.equal(r.modules[0].e2e, undefined);
    assert.equal(r.modules[1].combinedSource, 'e2e');
    assert.deepEqual(r.modules[1].combined, { lines: { covered: 1, total: 2 } });
  });
  it('keeps the reason of an e2e row that was not measured, never 0', () => {
    const r = mergeE2e({ modules: [unitRow] }, [{ path: 'a', measured: false, reason: 'budget' }], unitSets);
    assert.equal(r.modules[0].e2e, undefined);
    assert.equal(r.modules[0].e2eReason, 'budget');
  });
  it('names the state of a measured module that has an e2e row but no unit line sets', () => {
    const r = mergeE2e({ modules: [unitRow] }, [{ path: 'a', files: { 'a.ts': set([3], [3]) } }], {});
    assert.deepEqual(r.modules[0].e2e, { lines: { covered: 1, total: 1 } });
    assert.equal(r.modules[0].combined, undefined);
    assert.equal(r.modules[0].combinedReason, 'no unit line sets');
  });
  it('leaves totals reading the unit figures', () => {
    const r = mergeE2e({ modules: [unitRow] }, [{ path: 'a', files: { 'a.ts': set([3], [3]) } }], unitSets);
    assert.equal(totals(r).line, 66.7);
  });
});

describe('a module row', () => {
  const figures = { lines: { covered: 1, total: 2 }, branches: { covered: 0, total: 0 } };
  it('is measured with a report', () => assert.equal(moduleRow({ path: 'a', language: 'ts', figures, contentKey: 'k' }).measured, true));
  it('is not measured when the run was red, with the reason', () => {
    assert.deepEqual(moduleRow({ path: 'a', language: 'ts', figures, contentKey: 'k', failed: true }).reason, 'red');
  });
  it('is not measured with no report, or with zero lines (never 0%)', () => {
    assert.equal(moduleRow({ path: 'a', language: 'ts', figures: null, contentKey: 'k' }).reason, 'no report');
    const empty = { lines: { covered: 0, total: 0 }, branches: { covered: 0, total: 0 } };
    assert.equal(moduleRow({ path: 'a', language: 'java', figures: empty, contentKey: 'k' }).reason, 'no lines');
  });
});

describe('the plan and the budget', () => {
  const baseline = { modules: [{ path: 'a', measured: true, contentKey: 'k1', lines: { covered: 1, total: 2 }, branches: { covered: 0, total: 0 } }] };
  it('reuses an unchanged module and runs the changed one', () => {
    const { reuse, run } = plan({ modules: [{ path: 'a', contentKey: 'k1' }, { path: 'b', contentKey: 'k2' }], baseline });
    assert.deepEqual(reuse.map((m) => [m.path, m.reused]), [['a', true]]);
    assert.deepEqual(run.map((m) => m.path), ['b']);
  });
  it('drops the baseline e2e and combined figures of a reused row, keeping the unit ones', () => {
    const was = { ...baseline.modules[0], e2e: { lines: { covered: 1, total: 1 } }, combined: { lines: { covered: 2, total: 2 } }, combinedSource: 'both', e2eReason: 'x' };
    const [row] = plan({ modules: [{ path: 'a', contentKey: 'k1' }], baseline: { modules: [was] } }).reuse;
    assert.deepEqual(row, { path: 'a', language: undefined, contentKey: 'k1', measured: true, lines: { covered: 1, total: 2 }, branches: { covered: 0, total: 0 }, reused: true });
    for (const key of ['e2e', 'combined', 'combinedSource', 'e2eReason']) assert.equal(key in row, false);
  });
  it('re-runs a module whose key moved', () => {
    assert.deepEqual(plan({ modules: [{ path: 'a', contentKey: 'k9' }], baseline }).run.map((m) => m.path), ['a']);
  });
  it('cuts the modules it did not start inside the budget, and counts red suites', async () => {
    let t = 0;
    const figures = { lines: { covered: 1, total: 1 }, branches: { covered: 0, total: 0 } };
    const report = await collect({
      modules: [{ path: 'x', contentKey: '1' }, { path: 'y', contentKey: '2' }, { path: 'z', contentKey: '3' }],
      baseline: null,
      budgetMs: 10,
      now: () => t,
      runOne: async (m) => {
        t += 10;
        return m.path === 'x' ? { figures, failed: false } : { figures: null, failed: true };
      },
    });
    assert.deepEqual(report.modules.map((m) => [m.path, m.measured, m.reason ?? null]), [['x', true, null], ['y', false, 'budget'], ['z', false, 'budget']]);
    assert.equal(report.redSuites, 0);
  });
  it('a red run sets redSuites and leaves the module not measured', async () => {
    const report = await collect({ modules: [{ path: 'x', contentKey: '1' }], baseline: null, budgetMs: 1e9, runOne: async () => ({ figures: null, failed: true }) });
    assert.equal(report.redSuites, 1);
    assert.equal(report.modules[0].reason, 'red');
  });
});

describe('totals', () => {
  it('is a percentage over measured modules only, null with none', () => {
    const m = (c, t) => ({ measured: true, lines: { covered: c, total: t }, branches: { covered: 0, total: 0 } });
    assert.deepEqual(totals({ modules: [m(1, 2), m(3, 6), { measured: false }] }), { line: 50, branch: null, measured: 2, notMeasured: 1 });
    assert.equal(totals({ modules: [] }).line, null);
  });
});

import { figure as figureOf } from '../scripts/lib/coverage.mjs';
describe('figure dedupes repeated lines (JAVA-2730)', () => {
  it('counts a repeated line once', () => {
    assert.deepEqual(figureOf({ 'a.ts': { covered: [1, 1, 2], total: [1, 1, 2, 3] } }), { covered: 2, total: 3 });
  });
});
