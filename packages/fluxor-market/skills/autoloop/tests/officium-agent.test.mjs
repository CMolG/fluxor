import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAgent } from '../scripts/officium-agent.mjs';
import { summarize } from '../scripts/lib/officium-agent-summary.mjs';
import { agentUsage, recordAgentUsage } from '../scripts/lib/officium-agent-usage.mjs';

test('one group lookup keeps exact verdict and finding references, omitted rows, and its next page', async t => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ key: 'TEST-' + i, status: 'review', reviewOutcomes: [], reviewReturns: [] }));
  rows[0].reviewOutcomes = [{ id: 'exit', at: '2026-10-04', verdict: 'sent_back', reviewReturnId: 'finding' }];
  rows[0].reviewReturns = [{ id: 'finding', at: '2026-10-04', severity: 'P1', commentId: 'proof' }];
  rows[1].reviewOutcomes = null;
  const f = fixture(t, { answer: { view: 'progress', items: rows, nextCursor: 'page-two' } });
  const result = await runAgent({ operation: 'cards.search', params: { view: 'progress', jql: 'status = Review' } }, f.deps);
  assert.equal(f.calls.length, 1);
  assert.equal(result.facts.rows[0].latestOutcome.reviewReturnId, 'finding');
  assert.equal(result.facts.rows[0].latestReturn.commentId, 'proof');
  assert.equal(result.facts.rows[1].outcomes, null);
  assert.equal(result.facts.rows[2].outcomes, 0);
  assert.equal(result.facts.omittedRows, 1);
  assert.equal(result.facts.nextCursor, 'page-two');
  assert.equal(JSON.parse(readFileSync(result.original)).items.length, 7);
});

const request = { operation: 'cards.get', params: { projectId: 'p', keyOrId: 'TEST-1', view: 'full' }, question: 'Latest review evidence?' };
const card = { key: 'TEST-1', status: 'review', version: 7, description: 'words '.repeat(4000),
  comments: [{ id: 'later', createdAt: '2026-10-04', text: 'Gate evidence' }, { id: 'earlier', createdAt: '2026-10-01', text: 'Initial plan' }],
  reviewReturns: [{ severity: 'P1', commentId: 'earlier', at: '2026-10-02' }] };
function fixture(t, { model, answer = card } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lookup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [], prompts = [];
  return { calls, prompts, deps: { scratch: root, open: async () => ({ board: {
    projectId: 'p', query: async (...args) => { calls.push(args); return answer; },
    discover: async (...args) => { calls.push(args); return answer; },
  }, close() {} }), summarize: async (source, ...rest) => {
    prompts.push(source);
    return model ? model(source, ...rest) : { text: 'Review is pending.', usage: { input: 110, output: 4 } };
  } } };
}
test('one isolated lookup keeps exact facts, linked P1 evidence and the full source outside the parent reply', async (t) => {
  const f = fixture(t);
  const a = await runAgent(request, f.deps);
  const b = await runAgent(request, f.deps);
  assert.deepEqual(f.calls, [[request.operation, request.params], [request.operation, request.params]]);
  assert.notEqual(a.original, b.original);
  assert.equal(a.facts.version, 7);
  assert.equal(a.facts.latestCommentId, 'later');
  assert.equal(a.facts.latestReturn.commentId, 'earlier');
  assert.equal(a.facts.latestReturn.severity, 'P1');
  assert.equal(a.agent.model, 'gpt-6-luna');
  assert.deepEqual(a.agent.usage, { input: 110, output: 4 });
  assert.ok(f.prompts.every(prompt => prompt.length < 5200));
  assert.ok(JSON.stringify(a).length < 1600);
  assert.deepEqual(JSON.parse(readFileSync(a.original, 'utf8')), card);
  assert.equal(statSync(a.original).mode & 0o077, 0);
});
test('a summary outage preserves the completed operation and never calls Officium again', async (t) => {
  const f = fixture(t, { model() { throw new Error('model unavailable'); } });
  const a = await runAgent(request, f.deps);
  assert.equal(f.calls.length, 1);
  assert.equal(a.status, 'read');
  assert.equal(a.agent.status, 'unavailable');
  assert.equal(a.facts.latestCommentId, 'later');
  assert.ok(statSync(a.original).isFile());
});
test('an unsupported operation, a foreign project and a malformed request issue zero calls', async (t) => {
  const f = fixture(t);
  for (const q of [{ ...request, operation: 'cards.move' }, { ...request, params: { projectId: 'foreign' } }, { ...request, params: [] }])
    await assert.rejects(runAgent(q, f.deps));
  assert.deepEqual(f.calls, []);
});
test('discovery and arbitrary pointer selections preserve exact scalar types and identify omitted fields', async (t) => {
  const f = fixture(t, { answer: { operations: [{ key: 'cards.get', flag: false }], 'a/b': { '~name': 0 } } });
  const q = { operation: 'discover', params: { filter: 'cards.get' }, fields: ['/operations/0/flag', '/a~1b/~0name', '/absent'] };
  const a = await runAgent(q, f.deps);
  assert.deepEqual(f.calls, [['cards.get']]);
  assert.deepEqual(a.fields, { '/operations/0/flag': false, '/a~1b/~0name': 0 });
  assert.deepEqual(a.missingFields, ['/absent']);
});

test('fields alone need no summary, including zero, false and missing values', async t => {
  const f = fixture(t, { answer: { total: 0, pending: false } });
  const result = await runAgent({ operation: 'cards.search', fields: ['/total', '/pending', '/missing'] }, f.deps);
  assert.deepEqual(result.fields, { '/total': 0, '/pending': false });
  assert.deepEqual(result.missingFields, ['/missing']);
  assert.equal(result.agent.status, 'not-requested');
  assert.equal(f.prompts.length, 0);
  assert.ok(statSync(result.original).isFile());
  const asked = await runAgent({ ...request, fields: ['/total'] }, f.deps);
  assert.equal(asked.agent.status, 'completed');
  assert.equal(f.prompts.length, 1);
});

test('one tool-free model turn accepts the native skills-budget notice and rejects a tool action', (t) => {
  for (const extra of [{ type: 'error', message: 'Exceeded skills context budget. Catalog omitted.' }, { type: 'command_execution' }]) {
    const root = mkdtempSync(join(tmpdir(), 'lookup-model-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const child = (bin, args, opts) => {
      assert.equal(bin, 'codex');
      assert.ok(args.includes('--ephemeral') && args.includes('--ignore-user-config'));
      assert.equal(opts.cwd, root);
      assert.equal(opts.input, 'small source');
      const events = [{ type: 'item.completed', item: extra }, { type: 'item.completed', item: { type: 'agent_message', text: 'Ready.' } },
        { type: 'turn.completed', usage: { input_tokens: 90, cached_input_tokens: 80, output_tokens: 3 } }];
      return { status: 0, stdout: events.map(e => JSON.stringify(e)).join('\n') };
    };
    if (extra.type === 'error') assert.deepEqual(summarize('small source', root, child).usage, { input: 90, cachedInput: 80, output: 3 });
    else assert.throws(() => summarize('small source', root, child), /tool-free/);
  }
});

test('child tokens follow the parent thread and unknown costs stay visible', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lookup-meter-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { AUTOLOOP_CONTEXT_DIR: root, CODEX_THREAD_ID: 'parent-a' };
  const original = join(root, 'original.json');
  recordAgentUsage(original, { model: 'gpt-6-luna', status: 'completed', usage: { input: 90, cachedInput: 80, output: 3 } }, env);
  recordAgentUsage(original, { model: 'gpt-6-luna', status: 'unavailable' }, env);
  assert.deepEqual(agentUsage(root, 'parent-a'), { attempts: 2, unmetered: 1, fresh: 10, cached: 80, output: 3, gross: 93 });
  assert.equal(agentUsage(root, 'parent-b'), null);
  assert.equal(readdirSync(root).filter(p => p.startsWith('summary-')).length, 2);
});

test('one planning read keeps correction IDs, decisions and recurrence under a bounded summary', async t => {
  const fix = { type: 'escapedDefect', card: 'TEST-2', defectId: 'distinct-event', correctiveKey: 'TEST-3',
    correctiveStatus: 'done', correctiveVersion: 4, title: 'origin', quote: 'Keep controls visible. ' + 'x'.repeat(500) };
  const decision = { card: 'TEST-2', version: 3, type: 'decision', quote: 'Use an existing project default.' };
  const answer = { card: 'TEST-1', items: [fix], recurring: [{ area: { kind: 'rule', value: 'testing:edge' }, count: 3, reason: 'regression' }],
    knowledge: [decision], knowledgeTruncated: false, truncated: { findings: 2, cards: 1, window: false } };
  const f = fixture(t, { answer });
  const params = { keyOrId: 'TEST-1', recall: ['TEST-2'] };
  const { facts, original } = await runAgent({ operation: 'cards.priorFailures', params }, f.deps);
  assert.deepEqual(f.calls, [['cards.priorFailures', params]]);
  assert.equal(facts.findings[0].defectId, 'distinct-event');
  assert.equal(facts.findings[0].correctiveKey, 'TEST-3');
  assert.equal(facts.findings[0].correctiveStatus, 'done');
  assert.equal(facts.knowledge[0].quote, decision.quote);
  assert.equal(facts.knowledge[0].version, 3);
  assert.equal(facts.recurring[0].count, 3);
  assert.equal(facts.truncated.findings, 2);
  assert.deepEqual(JSON.parse(readFileSync(original)), answer);
  assert.ok(Buffer.byteLength(f.prompts[0]) <= 4800);
});

test('older servers omit recall, and a long history survives a summary outage in its receipt', async t => {
  const row = { card: 'TEST-2', type: 'sendBack', quote: 'x'.repeat(500) };
  const answer = { card: 'TEST-1', items: Array(40).fill(row), recurring: [] };
  const f = fixture(t, { answer, model() { throw Error('offline'); } });
  const read = await runAgent({ operation: 'cards.priorFailures', params: { keyOrId: 'TEST-1' } }, f.deps);
  assert.equal(read.facts.knowledge, undefined);
  assert.equal(read.facts.omittedFindings, 37);
  assert.equal(read.facts.findings.length, 3);
  assert.equal(JSON.parse(readFileSync(read.original)).items.length, 40);
  assert.equal(read.agent.status, 'unavailable');
  assert.equal(f.calls.length, 1);
});

test('a fourth correction and its guard survive a short or inaccurate summary, even after the window', async t => {
  const fixes = [3, 4, 5, 6].map(n => ({ type: 'escapedDefect', card: 'TEST-2', correctiveKey: 'TEST-' + n,
    correctiveStatus: 'done', correctiveVersion: n, defectId: 'regression-' + n, quote: 'Shift' }));
  const origin = { type: 'guard', card: 'TEST-2', version: 4, quote: 'See the plan.' };
  const guard = { type: 'guard', card: 'TEST-6', version: 6, quote: 'Check the tray on a short laptop.' };
  for (const archived of [false, true]) {
    const answer = { card: 'TEST-1', items: archived ? [] : fixes, recurring: [],
      knowledge: [origin, { ...origin, quote: 'Check each criterion.' }, ...(archived ? fixes : []), guard] };
    const f = fixture(t, { answer, model: () => ({ text: 'Missing details.' }) });
    const read = await runAgent({ operation: 'cards.priorFailures', params: { keyOrId: 'TEST-1', recall: ['TEST-2'] } }, f.deps);
    assert.deepEqual(read.facts.corrections, { 'TEST-2': ['TEST-3', 'TEST-4', 'TEST-5', 'TEST-6'] });
    assert.deepEqual(read.facts.knowledge[0], guard);
    assert.equal(read.facts.omittedKnowledge, answer.knowledge.length - 2);
    assert.ok(f.prompts[0].includes(guard.quote));
    assert.equal(f.calls.length, 1);
    assert.deepEqual(JSON.parse(readFileSync(read.original)), answer);
  }
});
