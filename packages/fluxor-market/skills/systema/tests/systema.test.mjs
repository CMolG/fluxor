import assert from 'node:assert/strict';
import { test } from 'node:test';

import { open, snapshot } from '../scripts/lib/baseline.mjs';
import { credential } from '../scripts/lib/client.mjs';
import { domainsOf, testFacts } from '../scripts/lib/test-facts.mjs';

const SHA = 'a'.repeat(40);
const attestation = (commit, suites) => () => JSON.stringify({ commit, suites });
const git = (a) => ({ 'rev-parse': a[1].endsWith('^{tree}') ? 'tree1' : SHA, 'merge-base': SHA })[a[0]];

function fakeCall(started) {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push({ path, body });
    if (path === '/snapshots') return started;
    if (path.endsWith(':complete')) return { id: 's1', status: 'COMPLETED' };
    return {};
  };
  return { calls, call };
}

test('facts for the commit measured are a rate; any other commit is not measured', () => {
  const ok = testFacts({ sha: SHA, readAttestation: attestation(SHA, [{ name: 'a', ok: true }, { name: 'b', ok: false }]) });
  assert.equal(ok.status, 'measured');
  const [tests] = domainsOf(ok);
  assert.deepEqual(tests.subMetrics, [{ id: 'pass-rate', value: 50 }, { id: 'suites-green', value: 0 }]);
  const other = testFacts({ sha: SHA, readAttestation: attestation('b'.repeat(40), [{ name: 'a', ok: true }]) });
  assert.equal(other.status, 'not-measured');
  assert.deepEqual(domainsOf(other), []);
});

test('no attestation file is not measured, never a number', () => {
  const facts = testFacts({ sha: SHA, readAttestation: () => { throw new Error('ENOENT'); } });
  assert.equal(facts.status, 'not-measured');
  assert.equal(domainsOf(facts).length, 0);
});

test('a snapshot submits no total and completes it', async () => {
  const { calls, call } = fakeCall({ snapshot: { id: 's1', status: 'RUNNING' }, reused: false });
  const r = await snapshot({ ref: 'HEAD', git, call, readAttestation: attestation('x', []), machine: 'm' });
  assert.equal(r.snapshot.status, 'COMPLETED');
  const submit = calls.find((c) => c.path.endsWith(':submit')).body;
  assert.deepEqual(submit.domains, []);
  assert.equal(JSON.parse(submit.artifacts[0].content).status, 'not-measured');
  assert.ok(!JSON.stringify(calls).includes('total'));
});

test('a completed snapshot of the same tree is reused untouched', async () => {
  const { calls, call } = fakeCall({ snapshot: { id: 's1', status: 'COMPLETED' }, reused: true });
  const r = await snapshot({ ref: 'HEAD', git, call, readAttestation: attestation(SHA, []), machine: 'm' });
  assert.equal(r.reused, true);
  assert.equal(calls.length, 1);
});

test('open records the branch at the merge-base, then the baseline', async () => {
  const { calls, call } = fakeCall({ snapshot: { id: 's1', status: 'RUNNING' }, reused: false });
  await open({ branch: 'control/x', baseRef: 'origin/main', git, call, readAttestation: attestation(SHA, [{ name: 'a', ok: true }]), machine: 'm' });
  assert.deepEqual(calls[0], { path: '/branches', body: { name: 'control/x', baseRef: SHA, baseTree: 'tree1' } });
  assert.equal(calls[1].path, '/snapshots');
});

test('no token or no project is a reason, not a failure', () => {
  assert.match(credential({ env: { OFFICIUM_HEARTBEAT_TOKEN_FILE: '/nope' }, root: '/nope', home: '/nope' }).reason, /token/);
  assert.match(credential({ env: { OFFICIUM_HEARTBEAT_TOKEN: 't' }, root: '/nope', home: '/nope' }).reason, /project/);
});

import { close, describe, sweep } from '../scripts/lib/sweep.mjs';

test('a red suite becomes a finding with its run as evidence', () => {
  const facts = testFacts({ sha: SHA, readAttestation: () => JSON.stringify({ commit: SHA, runAt: '2026-11-21T04:00Z', suites: [{ name: 'api', ok: false, seconds: 9 }, { name: 'ui', ok: true }] }) });
  const [tests] = domainsOf(facts);
  assert.equal(tests.findings.length, 1);
  assert.equal(tests.findings[0].id, 'tests:red:api');
  assert.match(tests.findings[0].evidence, /2026-11-21T04:00Z/);
});

test('sweep compares the tip with the current merge-base and says when the base moved', async () => {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push({ method, path, body });
    if (path === '/snapshots') return { snapshot: { id: `s${calls.length}`, status: 'COMPLETED' }, reused: true };
    if (path === '/branches:recordSweep') return { baseRef: 'old-base' };
    if (path.startsWith('/snapshots:compare')) return { domains: [{ domain: 'tests', verdict: 'REGRESSED', baselineScore: 100, sweepScore: 50, newFindings: [{ title: 'Suite api is red', evidence: 'commit x' }] }] };
    return {};
  };
  const g = (a) => ({ 'rev-parse': 't'.repeat(40), 'merge-base': 'b'.repeat(40) })[a[0]];
  const r = await sweep({ branch: 'control/x', baseRef: 'origin/main', git: g, call, readAttestation: attestation('x', []), machine: 'm' });
  assert.equal(r.baseMoved, true);
  assert.equal(Object.hasOwn(calls.find((c) => c.path === '/branches:recordSweep').body, 'requestId'), false);
  const text = describe(r);
  assert.match(text, /1 regressed/);
  assert.match(text, /merged main since/);
  assert.match(text, /Suite api is red/);
});

test('sweep measures the tip it is given, not whatever the branch name resolves to', async () => {
  const tip = 'c'.repeat(40);
  const requestId = '180e90fe-d3da-4a2d-b748-11da85c7e42e';
  const recorded = [];
  const call = async (method, path, body) => {
    if (path === '/snapshots') return { snapshot: { id: 's', status: 'COMPLETED' }, reused: true };
    if (path === '/branches:recordSweep') recorded.push(body);
    if (path.startsWith('/snapshots:compare')) return { domains: [] };
    return {};
  };
  const g = (a) => {
    if (a[0] === 'rev-parse' && a[1] === 'control/x') throw new Error('must not resolve the branch');
    return a[0] === 'merge-base' ? 'b'.repeat(40) : '';
  };
  const r = await sweep({ branch: 'control/x', tip, requestId, baseRef: 'origin/main', git: g, call, readAttestation: attestation('x', []), machine: 'm' });
  assert.equal(r.tip, tip);
  assert.deepEqual(recorded.map((body) => body.requestId), [requestId]);
});

// card://JAVA-2739: committing first makes a later failure ineligible for timeout reporting.
for (const comparison of [
  new Error('comparison unavailable'),
  {},
  { domains: [{ domain: 'tests', verdict: 'unknown' }] },
  { domains: [{ domain: 'tests', verdict: 'REGRESSED', newFindings: [null] }] },
]) {
  test(`a sweep leaves its request pending when the comparison is ${comparison.message ?? JSON.stringify(comparison)}`, async () => {
    let pending = true;
    const call = async (method, path) => {
      if (path === '/snapshots') return { snapshot: { id: 's', status: 'COMPLETED' }, reused: true };
      if (path === '/branches:recordSweep') pending = false;
      if (path.startsWith('/snapshots:compare')) {
        if (comparison instanceof Error) throw comparison;
        return comparison;
      }
    };
    const run = sweep({ branch: 'control/x', tip: 'a'.repeat(40),
      requestId: '180e90fe-d3da-4a2d-b748-11da85c7e42e', baseRef: 'origin/main',
      git: () => 'b'.repeat(40), call, readAttestation: attestation('x', []), machine: 'm' });
    const outcome = await run.catch((error) => error);
    assert.equal(pending, true, 'the failure report can still settle the pending request');
    assert.match(outcome.message, /comparison/);
  });
}

test('a committed verdict requires no further reads, even without branch metadata', async () => {
  const calls = [];
  const verdict = { domains: [] };
  const call = async (method, path) => {
    calls.push(path);
    if (path === '/snapshots') return { snapshot: { id: 's', status: 'COMPLETED' }, reused: true };
    if (path.startsWith('/snapshots:compare')) return verdict;
    if (path === '/branches:recordSweep') return {};
    throw new Error(`unexpected call: ${method} ${path}`);
  };
  const result = await sweep({ branch: 'control/x', tip: 'a'.repeat(40), baseRef: 'origin/main',
    git: () => 'b'.repeat(40), call, readAttestation: attestation('x', []), machine: 'm' });
  assert.equal(result.verdict, verdict);
  assert.equal(result.openedBaseRef, null);
  assert.deepEqual(calls.slice(2).map((path) => path.split('?')[0]),
    ['/snapshots:compare', '/branches:recordSweep']);
});

test('an unchanged sweep reports no regression', () => {
  const r = { branch: 'b', baseRef: 'a'.repeat(40), baseMoved: false, verdict: { domains: [{ domain: 'tests', verdict: 'UNCHANGED', newFindings: [] }] } };
  assert.match(describe(r), /no regression/);
});

test('close resolves the merge tree and sends the commit', async () => {
  let sent;
  await close({ branch: 'b', mergeCommit: 'c1', git: () => 'tree9', call: async (m, p, body) => { sent = { p, body }; return {}; } });
  assert.deepEqual(sent, { p: '/branches:close', body: { name: 'b', status: 'merged', mergeCommit: 'c1', mergeTree: 'tree9' } });
});
