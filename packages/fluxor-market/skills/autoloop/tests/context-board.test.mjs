import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import {
  BoardError, changesView, fullToFile, fullView, indexOf, openBoard, projectSkills, readiness, reviewView, schemaOf, searchOf,
} from '../scripts/lib/context-board.mjs';
import { run } from '../scripts/context-board.mjs';
import { toolResult } from '../scripts/lib/context-board-rpc.mjs';

const project = (extra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxboard-'));
  mkdirSync(join(dir, '.harness', 'config'), { recursive: true });
  writeFileSync(join(dir, '.harness', 'config', 'backlog.json'), JSON.stringify({ mcpServer: 'officium', project: { id: 'P-1' }, ...extra }));
  return dir;
};

/** A fake session: records every request and answers MCP calls from `handlers`. */
const fakeOpen = (handlers, log = []) => async ({ projectId }) => ({
  threadId: 'T1',
  projectId,
  close: () => log.push('closed'),
  request: async (method, params) => {
    log.push({ method, params });
    if (method === 'skills/list') return { data: [{ cwd: params.cwds[0], errors: [], skills: [{ name: 'autoloop', path: '/s/autoloop/SKILL.md', enabled: true, scope: 'repo' }] }] };
    const { tool, arguments: args } = params;
    const answer = tool === 'discover' ? handlers.discover : handlers[args.operation];
    if (answer instanceof Error) throw answer;
    return { content: [{ type: 'text', text: JSON.stringify(typeof answer === 'function' ? answer(args.params) : answer) }] };
  },
});

const DISCOVER = { operations: [
  { mode: 'read', key: 'cards.get', summary: 'Read a card' },
  { mode: 'write', key: 'cards.move', summary: 'Move a card' },
  { mode: 'read', key: 'sprints.list', summary: 'List sprints' },
  { mode: 'read', key: 'discover', summary: 'List operations' },
] };

describe('discover views', () => {
  test('index is families to suffixes, search matches key and summary, schema is the scoped entry', () => {
    assert.deepEqual(indexOf(DISCOVER), { cards: ['get', 'move'], discover: [], sprints: ['list'] });
    assert.deepEqual(searchOf(DISCOVER, 'card move').map((o) => o.key), ['cards.move']);
    assert.deepEqual(searchOf(DISCOVER, 'sprints').map((o) => o.key), ['sprints.list']);
    assert.equal(schemaOf(DISCOVER, 'sprints.list').summary, 'List sprints');
    assert.throws(() => schemaOf(DISCOVER, 'sprints'), /no operation named/);
  });
  test('a scoped discover sends the filter', async () => {
    const log = [];
    const { board } = await openBoard({ cwd: project(), open: fakeOpen({ discover: DISCOVER }, log) });
    await board.discover('cards.get');
    await board.discover();
    assert.deepEqual(log.map((l) => l.params.arguments), [{ filter: 'cards.get' }, {}]);
  });
});

describe('the allowlist', () => {
  test('a write, or anything unlisted, is refused before it is sent', async () => {
    const log = [];
    const { board } = await openBoard({ cwd: project(), open: fakeOpen({}, log) });
    for (const op of ['cards.move', 'cards.comment', 'cards.unknown', 'discover']) {
      await assert.rejects(board.query(op), (e) => e.code === 'denied');
    }
    assert.equal(log.filter((l) => l.method === 'mcpServer/tool/call').length, 0);
  });

  test('a read carries the thread, the exact server name and the project from backlog.json, which a caller cannot override', async () => {
    const log = [];
    const { board } = await openBoard({ cwd: project(), open: fakeOpen({ 'cards.next': { key: 'A-1' } }, log) });
    assert.deepEqual(await board.query('cards.next', { projectId: 'OTHER' }), { key: 'A-1' });
    assert.deepEqual(log[0].params, { threadId: 'T1', server: 'officium', tool: 'query', arguments: { operation: 'cards.next', params: { projectId: 'P-1' } } });
  });

  test('skills come from skills/list for the same cwd', async () => {
    const cwd = project();
    const calls = [];
    const { board } = await openBoard({ cwd, open: fakeOpen({}, calls) });
    assert.deepEqual(await board.skills(), [{ name: 'autoloop', path: '/s/autoloop/SKILL.md', enabled: true, scope: 'repo' }]);
    assert.deepEqual(calls.map(c => c.method), ['plugin/list', 'skills/list']);
    assert.deepEqual(calls[1].params, { cwds: [cwd], forceReload: true });
    assert.equal(projectSkills({ data: [] }).length, 0);
  });
});

describe('review view', () => {
  const T = (n) => `2026-01-0${n}T00:00:00Z`;
  const cm = (id, n, text, parentId = null) => ({ id, cardId: 'k', author: 'a', text, createdAt: T(n), updatedAt: T(n), parentId });
  const FINDINGS = 'Findings:\n| id | severity | class | where | finding | confidence |\n| --- | --- | --- | --- | --- | --- |\n| F1 | P0 | c | a.js:1 | one | high |\n| F2 | P1 | c | b.js:2 | two | high |\n| F3 | P1 | c | c.js:3 | three | high |';
  const row = (f, fix) => `| ${f} | ${fix} | red then green | \`npm test\` |`;
  const PLAN = (rows) => `Remediation plan:\n| finding | fix | test | check |\n| --- | --- | --- | --- |\n${rows.join('\n')}`;
  const base = (comments) => ({
    key: 'K-1',
    status: 'todo',
    version: 4,
    comments,
    reviewReturns: [{ id: 'r1', at: T(3), by: 'rev', role: 'reviewer', from: 'review', to: 'todo', reasons: ['x'], commentId: 'c3', severity: 'P0' }],
    reviewOutcomes: [{ id: 'o1', at: T(3), by: 'rev', role: 'reviewer', verdict: 'send-back', observations: 'o', reviewReturnId: 'r1' }],
  });

  test('keeps the exact send-back comment, its exit and the plan rows of the window; later comments only counted', () => {
    const view = reviewView(base([cm('c1', 1, FINDINGS), cm('c2', 2, PLAN([row('F1', 'fix1'), row('F2, F3', 'fix23')])), cm('c3', 3, 'send back'), cm('c4', 4, 'zzz-after')]));
    const sb = view.sendBacks[0];
    assert.equal(sb.sendBackComment.text, 'send back');
    assert.equal(sb.sendBackComment.createdAt, T(3));
    assert.equal(sb.review.verdict, 'send-back');
    assert.deepEqual(sb.remediation.findingIds, ['F1', 'F2', 'F3']);
    assert.deepEqual(sb.remediation.plan.map((p) => [p.finding, p.fix, p.check]), [['F1', 'fix1', 'npm test'], ['F2', 'fix23', 'npm test'], ['F3', 'fix23', 'npm test']]);
    assert.equal(sb.remediation.missingPlanRows, undefined);
    assert.equal(view.laterComments, 1);
    assert.equal(JSON.stringify(view).includes('zzz-after'), false);
  });
  test('a plan posted as a linked reply outside the window fills the open rows; the rest is declared missing', () => {
    const view = reviewView(base([cm('c1', 1, FINDINGS), cm('c3', 3, 'send back'), cm('c5', 5, PLAN([row('F1', 'late1'), row('F2', 'late2')]), 'c3')]));
    const rem = view.sendBacks[0].remediation;
    assert.deepEqual(rem.plan.map((p) => p.finding), ['F1', 'F2']);
    assert.equal(rem.plan[0].via, 'linked:c5');
    assert.deepEqual(rem.missingPlanRows, ['F3']);
    assert.deepEqual(rem.sources.map((c) => c.id), ['c1', 'c5']);
  });
  test('a send-back whose comment is gone is declared missing', () => {
    const view = reviewView(base([]));
    assert.equal(view.sendBacks[0].sendBackComment, null);
    assert.deepEqual(view.sendBacks[0].missing, ['comment c3']);
  });
});

describe('changes and full', () => {
  const card = { key: 'K-1', version: 3, comments: [{ id: 'c1', text: 'a' }], activities: [{ id: 'a1', kind: 'move' }] };
  test('receipts carry id and a content digest that moves with the content, activities included', () => {
    const one = changesView(card);
    assert.deepEqual(one.receipts.map((r) => `${r.kind}:${r.id}`), ['comments:c1', 'activities:a1']);
    const edited = changesView({ ...card, activities: [{ id: 'a1', kind: 'edit' }] });
    assert.notEqual(one.receipts[1].digest, edited.receipts[1].digest);
    assert.equal(one.receipts[0].digest, edited.receipts[0].digest);
  });
  test('the card digest moves on a new comment at the same version', () => {
    const more = { ...card, comments: [...card.comments, { id: 'c2', text: 'b' }] };
    assert.equal(more.version, card.version);
    assert.notEqual(changesView(card).digest, changesView(more).digest);
  });
  test('an immutable snapshot reports the delta and is never overwritten', () => {
    const file = join(project(), 'snap.json');
    assert.equal(changesView(card, 0, { snapshot: file }).snapshot, 'created');
    const more = { ...card, comments: [{ id: 'c1', text: 'a2' }, { id: 'c2', text: 'b' }], activities: [] };
    const delta = changesView(more, 0, { snapshot: file }).since;
    assert.deepEqual(delta.added.map((r) => r.id), ['c2']);
    assert.deepEqual(delta.changed.map((r) => r.id), ['c1']);
    assert.deepEqual(delta.removed, [{ kind: 'activities', id: 'a1' }]);
    assert.equal(changesView(card, 0, { snapshot: file }).since.sameCard, true);
    const changed = { ...card, actionPlan: 'new plan', comments: Array.from({ length: 60 }, (_, i) => ({ id: i })) };
    const first = changesView(changed, 0, { snapshot: file });
    assert.deepEqual(first.since.fields, ['actionPlan']);
    assert.equal(first.since.added.length, 25);
    assert.equal(changesView(changed, first.nextCursor, { snapshot: file }).since.added[0].id, 25);
  });
  test('pages with a cursor', () => {
    const big = { key: 'K', comments: Array.from({ length: 60 }, (_, i) => ({ id: i })) };
    const p1 = changesView(big);
    assert.equal(p1.receipts.length, 25);
    assert.equal(changesView(big, p1.nextCursor).receipts[0].id, 25);
  });
  test('full is complete across chunks', () => {
    const big = { key: 'K', description: 'x'.repeat(30_000) };
    let cursor = 0;
    let body = '';
    for (;;) {
      const part = fullView(big, cursor);
      body += part.chunk;
      if (part.nextCursor === undefined) break;
      cursor = part.nextCursor;
    }
    assert.deepEqual(JSON.parse(body), big);
  });
  test('a file ref stays under cwd and never overwrites', () => {
    const cwd = project();
    const ref = fullToFile(card, 'out.json', cwd);
    assert.equal(JSON.parse(readFileSync(join(cwd, 'out.json'), 'utf8')).key, 'K-1');
    assert.equal(ref.file, 'out.json');
    assert.throws(() => fullToFile(card, 'out.json', cwd), /already exists/);
    assert.throws(() => fullToFile(card, '../escape.json', cwd), (e) => e.code === 'denied');
    assert.equal(existsSync(join(cwd, '..', 'escape.json')), false);
  });
});

describe('readiness', () => {
  const board = (cards, lane = [], fail) => ({
    query: async (op, p) => {
      if (fail) throw fail;
      if (op === 'cards.needsHuman') return lane;
      return cards[p.keyOrId];
    },
  });
  test('ready, blocked by an unfinished blocker, finished blockers pass', async () => {
    const ok = await readiness(board({ K: { key: 'K', status: 'todo', phase: 'build', version: 2, blockedBy: ['B'] }, B: { key: 'B', status: 'done' } }), 'K');
    assert.deepEqual(ok, { key: 'K', ready: true, state: 'ready', phase: 'build', status: 'todo', version: 2, reasons: [] });
    const blocked = await readiness(board({ K: { key: 'K', status: 'todo', blockedBy: ['B'] }, B: { key: 'B', status: 'doing' } }), 'K');
    assert.equal(blocked.ready, false);
    assert.match(blocked.reasons[0], /B \(doing\)/);
    assert.equal((await readiness(board({ K: { key: 'K', status: 'todo', blocked: true } }), 'K')).state, 'blocked');
  });
  test('a rejected blocker keeps blocking', async () => {
    const r = await readiness(board({ K: { key: 'K', status: 'todo', blockedBy: ['B'] }, B: { key: 'B', status: 'rejected' } }), 'K');
    assert.equal(r.state, 'blocked');
  });
  test('open request by status, human-owned and finished', async () => {
    const todo = { K: { key: 'K', status: 'todo' } };
    assert.equal((await readiness(board(todo, [{ key: 'K', request: { id: 'r1', status: 'open' } }]), 'K')).state, 'waiting-human');
    assert.equal((await readiness(board(todo, [{ key: 'K', request: { id: 'r1', status: 'answered' } }]), 'K')).ready, true);
    assert.equal((await readiness(board({ K: { key: 'K', status: 'todo', executor: 'human' } }), 'K')).state, 'human-owned');
    const done = await readiness(board({ K: { key: 'K', status: 'done' } }), 'K');
    assert.deepEqual([done.state, done.ready], ['finished', false]);
  });
  test('the CLI reads review units by their synthetic key and reports the sweep phase', async () => {
    const dir = project();
    const log = [];
    const key = 'PX-1@review';
    const epic = { key: 'PX-1', category: 'epic', status: 'doing', phase: 'action', executor: 'ai', blocked: true };
    let unitKey = key;
    let sweep = { phase: 'review', checkpoints: [{ key: 'PX-2', status: 'review' }], next: null };
    let requests = [];
    const open = fakeOpen({
      'cards.unit': params => {
        assert.equal(params.key, key);
        return { ...epic, key: unitKey, phase: sweep?.phase ?? epic.phase, sweep };
      },
      'cards.needsHuman': () => requests,
    }, log);
    let response;
    const ask = () => run(['ready', key, '--cwd', dir], { open, out: stdout => { response = JSON.parse(stdout); } });
    assert.equal(await ask(), 0);
    assert.deepEqual([response.key, response.ready, response.status, response.phase], [key, true, 'review', 'review']);
    requests = [{ key: epic.key, request: { id: 'r1', status: 'open' } }];
    assert.equal(await ask(), 0);
    assert.equal(response.ready, false);
    requests = [];
    unitKey = epic.key;
    assert.equal(await ask(), 3);
    assert.equal(response.ready, null);
    unitKey = 'PX-9@review';
    assert.equal(await ask(), 3);
    assert.equal(response.ready, null);
    unitKey = key;
    sweep = null;
    assert.equal(await ask(), 0);
    assert.equal(response.ready, false);
    assert.equal(log.some(row => row.params?.arguments.operation === 'cards.get'), false);
  });

  test('the CLI uses an epic sweep phase and still admits standalone epic Refine', async () => {
    const dir = project();
    const key = 'PX-1';
    let epic = { key, category: 'epic', status: 'doing', phase: 'action', executor: 'ai' };
    let sweep = { phase: 'review', checkpoints: [{ key: 'PX-2', status: 'review' }] };
    const open = fakeOpen({
      'cards.get': () => epic,
      'cards.unit': () => ({ ...epic, sweep }),
      'cards.needsHuman': [],
    });
    let response;
    const ask = () => run(['ready', key, '--cwd', dir], { open, out: stdout => { response = JSON.parse(stdout); } });
    assert.equal(await ask(), 0);
    assert.deepEqual([response.ready, response.status, response.phase], [true, 'review', 'review']);
    sweep = { phase: 'action', next: 'PX-3', checkpoints: [{ key: 'PX-3', status: 'todo' }] };
    assert.equal(await ask(), 0);
    assert.deepEqual([response.ready, response.status, response.phase], [true, 'todo', 'action']);
    sweep = null;
    epic = { ...epic, status: 'refine', phase: 'refine' };
    assert.equal(await ask(), 0);
    assert.deepEqual([response.ready, response.status, response.phase], [true, 'refine', 'refine']);
  });

  test('a connector or transport error is ready null, never ready', async () => {
    const r = await readiness(board({}, [], new BoardError('boom', { code: 'transport' })), 'K');
    assert.deepEqual([r.state, r.ready], ['indeterminate', null]);
  });
});

describe('toolResult', () => {
  test('parses JSON text, keeps plain text, throws on isError', () => {
    assert.deepEqual(toolResult({ content: [{ type: 'text', text: '{"a":1}' }] }), { a: 1 });
    assert.equal(toolResult({ content: [{ type: 'text', text: 'hi' }] }), 'hi');
    assert.throws(() => toolResult({ isError: true, content: [{ type: 'text', text: 'nope' }] }), /nope/);
  });
});
