import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clampMinutes, sweepBudgets, contentKey, coverageReport, coverageWithSidecar, discover, measureOne } from '../scripts/lib/coverage-run.mjs';
import { changedModules } from '../scripts/lib/sweep.mjs';

const list = (dir, name) => ({ 'javadaba-api': ['javadaba-api/m/pom.xml'], packages: ['packages/ui/vitest.config.ts'] })[dir]?.filter((f) => f.endsWith(name)) ?? [];

describe('the coverage runner', () => {
  it('discovers java, ts and node modules', () => {
    const m = discover({ list, exists: (d) => d === 'scripts/test' });
    assert.deepEqual(m.map((x) => `${x.language}:${x.path}`), ['java:javadaba-api/m', 'ts:packages/ui', 'node:scripts/test']);
  });

  it('keys a module by its subtree and the root files', () => {
    const git = (a) => (a[1].endsWith('pnpm-lock.yaml') ? (() => { throw new Error('x'); })() : `h(${a[1]})`);
    assert.equal(contentKey({ git, sha: 's', path: 'p' }), 'h(s:p):h(s:javadaba-api/pom.xml):-:h(s:vitest.base.config.ts)');
  });

  it('says every module was not measured for a commit that is not HEAD', async () => {
    const r = await coverageReport({ sha: 'a', head: 'b', git: () => 'k', list, exists: () => false });
    assert.equal(r.modules.length, 2);
    assert.ok(r.modules.every((m) => m.measured === false && m.reason === 'not-at-head'));
  });

  it('distinguishes an instrument stopped at the cutoff from a red test suite', async () => {
    const list = (dir) => dir === 'packages' ? ['packages/test/vitest.config.ts'] : [];
    const result = await coverageReport({
      sha: 'a', head: 'a', git: () => 'k', list, exists: () => false,
      run: async () => ({ ok: false, reason: 'budget' }), read: () => null, tmp: '/t', now: () => 0,
    });
    assert.equal(result.modules[0].reason, 'budget');
    assert.equal(result.redSuites, 0);
  });

  it('clamps a budget to the time left before the deadline, by the share asked', () => {
    assert.equal(clampMinutes({ configured: 30, deadlineMs: undefined, now: 0, share: 0.5 }), 30);
    assert.equal(clampMinutes({ configured: 30, deadlineMs: 20 * 60_000, now: 0, share: 0.5 }), 10);
    assert.equal(clampMinutes({ configured: 5, deadlineMs: 60 * 60_000, now: 0, share: 0.5 }), 5);
    assert.equal(clampMinutes({ configured: 30, deadlineMs: 1000, now: 5000, share: 1 }), 0);
  });

  it('measures a vitest module and flags a red run', async () => {
    const summary = JSON.stringify({ total: { lines: { covered: 5, total: 10 }, branches: { covered: 1, total: 2 } } });
    const run = async () => ({ ok: true });
    const r = await coverageReport({ sha: 'a', head: 'a', git: () => 'k', list, exists: () => false, run, read: (f) => (f.endsWith('coverage-summary.json') ? summary : null), tmp: '/t' , now: () => 0 });
    const ts = r.modules.find((m) => m.language === 'ts');
    assert.deepEqual(ts.lines, { covered: 5, total: 10 });
    assert.equal(r.modules.find((m) => m.language === 'java').reason, 'no report');
    const red = await coverageReport({ sha: 'a', head: 'a', git: () => 'k', list, exists: () => false, run: async () => ({ ok: false }), read: () => null, tmp: '/t', now: () => 0 });
    assert.equal(red.redSuites, 2);
  });

  it('runs a java module through the tier runner from javadaba-api', async () => {
    const calls = [];
    const run = async (argv, o) => (calls.push({ argv, cwd: o?.cwd }), { ok: true });
    await coverageReport({ sha: 'a', head: 'a', git: () => 'k', list, exists: () => false, run, read: () => null, tmp: '/t', now: () => 0 });
    const java = calls.find((c) => c.argv[1] === '../scripts/api-tier-run.mjs');
    assert.deepEqual(java.argv.slice(2), ['fast', '-Dcoverage', '-pl', 'm']);
    assert.equal(java.cwd, 'javadaba-api');
  });

  it('hands the unit line sets to the sidecar by content key, never into the report (JAVA-2730)', async () => {
    const lcov = 'SF:a.ts\nDA:1,1\nDA:2,0\nBRDA:1,0,0,1\nend_of_record\n';
    const read = (f) => (f.endsWith('lcov.info') ? lcov : f.endsWith('coverage-summary.json') ? JSON.stringify({ total: { lines: { covered: 1, total: 2 }, branches: { covered: 1, total: 1 } } }) : null);
    const sets = {};
    const r = await coverageReport({ sha: 'a', head: 'a', git: () => 'k', list, exists: () => false, run: async () => ({ ok: true }), read, tmp: '/t', now: () => 0, sets });
    assert.deepEqual(sets['k:k:k:k'], { 'packages/ui/a.ts': { covered: [1], total: [1, 2] } });
    assert.equal(JSON.stringify(r).includes('"files"'), false);
  });

  it('keys every language\'s line sets by repo-relative path, the e2e producers\' spelling', async () => {
    const xml = '<report><package name="com/x"><sourcefile name="Foo.java"><line nr="1" mi="0" ci="1"/></sourcefile></package></report>';
    const abs = 'SF:/repo/scripts/test/t.mjs\nDA:1,1\nend_of_record\n';
    const javaOnly = (f) => (f.endsWith('jacoco.xml') ? xml : f.endsWith('jacoco.csv') ? 'LINE_MISSED,LINE_COVERED,BRANCH_MISSED,BRANCH_COVERED\n0,1,0,0' : null);
    const java = await measureOne({ module: { language: 'java', path: 'javadaba-api/m' }, run: async () => ({ ok: true }), tmp: '/t', read: javaOnly, root: '/repo' });
    assert.deepEqual(Object.keys(java.files), ['javadaba-api/m/src/main/java/com/x/Foo.java']);
    const node = await measureOne({ module: { language: 'node', path: 'scripts/test' }, run: async () => ({ ok: true }), tmp: '/t', read: (f) => (f.endsWith('.lcov') ? abs : null), root: '/repo' });
    assert.deepEqual(Object.keys(node.files), ['scripts/test/t.mjs']);
  });

  it('maps a diff to the changed modules', () => {
    assert.deepEqual(changedModules('packages/ui/a.ts\nx/y', ['packages/ui', 'packages/uix', 'x']), ['packages/ui', 'x']);
  });
});

describe('the coverage sidecar (JAVA-2730)', () => {
  // vitest may write an absolute SF: the sidecar must still key it as the e2e producers do (repo-relative).
  const lcov = 'SF:/repo/packages/ui/a.ts\nDA:1,1\nDA:2,0\nend_of_record\n';
  const summary = JSON.stringify({ total: { lines: { covered: 1, total: 2 }, branches: { covered: 0, total: 0 } } });
  const disk = {};
  const read = (f) => disk[f] ?? (f.endsWith('lcov.info') ? lcov : f.endsWith('coverage-summary.json') ? summary : null);
  const args = { sha: 'a', head: 'a', git: () => 'k', list, exists: () => false, run: async () => ({ ok: true }), read, write: (f, t) => { disk[f] = t; }, tmp: '/t', now: () => 0, cacheDir: '/c', root: '/repo' };

  it('persists the unit sets, then counts a source both sides reach once (never a sum) on a reused unit row', async () => {
    const first = await coverageWithSidecar(args);
    assert.equal(first.modules.find((m) => m.language === 'ts').combinedSource, 'unit');
    assert.deepEqual(JSON.parse(disk['/c/coverage-sets.json'])['k:k:k:k'], { 'packages/ui/a.ts': { covered: [1], total: [1, 2] } });
    disk['/c/e2e-rows.json'] = JSON.stringify([{ sha: 'a', path: 'packages/ui', files: { 'packages/ui/a.ts': { covered: [2], total: [2] } } }]);
    const baseline = { modules: first.modules };
    const reuse = { ...args, baseline, run: async (argv) => (argv[0] === 'pnpm' ? (() => { throw new Error('must reuse'); })() : { ok: true }) };
    const second = await coverageWithSidecar(reuse);
    const ts = second.modules.find((m) => m.language === 'ts');
    assert.equal(ts.reused, true);
    assert.deepEqual(ts.combined, { lines: { covered: 2, total: 2 } });
    assert.equal(ts.combinedSource, 'both');
    assert.deepEqual(ts.lines, { covered: 1, total: 2 });
  });

  it('ignores e2e rows another commit left: a sweep at a new sha reports no e2e and no combined from them', async () => {
    disk['/c/e2e-rows.json'] = JSON.stringify([{ sha: 'a1', path: 'packages/ui', files: { 'packages/ui/a.ts': { covered: [2], total: [2] } } }]);
    const report = await coverageWithSidecar({ ...args, sha: 'b2', head: 'b2' });
    const ts = report.modules.find((m) => m.language === 'ts');
    assert.equal(ts.e2e, undefined);
    assert.equal(ts.combinedSource, 'unit');
    assert.deepEqual(ts.combined, { lines: ts.lines });
  });
});

describe('sweepBudgets reads the sweep environment (JAVA-2739)', () => {
  const config = { coverage: { budgetMinutes: 30 }, mutation: { budgetMinutes: 30 } };

  it('a deadline in the past leaves coverage and mutation no minutes', () => {
    const b = sweepBudgets({ env: { SYSTEMA_DEADLINE_MS: '1000' }, config, now: 5000 });
    assert.equal(b.coverageMinutes, 0);
    assert.equal(b.mutationMinutes, 0);
  });

  it('coverage gets half of the time left and mutation the whole of it, each capped by its configured budget', () => {
    const b = sweepBudgets({ env: { SYSTEMA_DEADLINE_MS: String(20 * 60_000) }, config, now: 0 });
    assert.equal(b.coverageMinutes, 10);
    assert.equal(b.mutationMinutes, 20);
  });

  it('no deadline: the configured budgets', () => {
    const b = sweepBudgets({ env: {}, config, now: 0 });
    assert.deepEqual([b.coverageMinutes, b.mutationMinutes], [30, 30]);
  });

  it('AUTOLOOP_RUN_SHARE is read before AUTOLOOP_SLOTS, and the threads never fall under one', () => {
    assert.equal(sweepBudgets({ env: { AUTOLOOP_RUN_SHARE: '2', AUTOLOOP_SLOTS: '8' }, config, cores: 16 }).threads, 8);
    assert.equal(sweepBudgets({ env: { AUTOLOOP_SLOTS: '4' }, config, cores: 16 }).threads, 4);
    assert.equal(sweepBudgets({ env: { AUTOLOOP_RUN_SHARE: '64' }, config, cores: 16 }).threads, 1);
  });
});
