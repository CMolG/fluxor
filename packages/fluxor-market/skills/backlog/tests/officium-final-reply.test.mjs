// officium-final-reply.mjs against a fake MCP board (injected fetchImpl): post, read back, move, and every refusal.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../scripts/officium-final-reply.mjs';

const PROJECT = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'sekrit-mcp-token';
const dir = mkdtempSync(join(tmpdir(), 'final-reply-'));
const configPath = join(dir, 'backlog.json');
writeFileSync(configPath, JSON.stringify({ project: { id: PROJECT }, mcpUrl: 'http://board.test/mcp' }));
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** A fake board: `opts` shapes its answers; `calls` records every operation with its params. */
function board(opts = {}) {
  const calls = [];
  const stored = [...(opts.comments ?? [{ id: 'c1', text: 'a' }, { id: 'c2', text: 'b' }, { id: 'c3', text: 'c' }])];
  const answers = {
    'cards.get': (p) => (p.view === 'full' ? { comments: stored } : { version: 7 }),
    'cards.comment': (p) => {
      if (opts.postError) return { error: 'refused' };
      stored.push({ id: 'c4', text: opts.mangle ? p.text + '!' : p.text.replace(/^\s+|\s+$/g, '') });
      return { id: 'c4' };
    },
    'cards.move': () => (opts.moveError ? { error: opts.moveError } : { ok: true }),
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, method: body.method, ...(body.params?.arguments ?? {}) });
    if (opts.status) return { ok: false, status: opts.status };
    const result = body.method === 'initialize' ? {} : { content: [{ type: 'text', text: JSON.stringify(answers[body.params.arguments.operation](body.params.arguments.params)) }] };
    return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result }) };
  };
  return { fetchImpl, calls, ops: () => calls.filter((c) => c.operation).map((c) => c.operation) };
}

const env = { OFFICIUM_BACKLOG_CONFIG: configPath, OFFICIUM_MCP_TOKEN: TOKEN };
function files(reply, events = [{ type: 'turn.completed' }]) {
  const f = join(dir, `r${Math.random()}`);
  writeFileSync(`${f}.reply`, reply ?? '');
  writeFileSync(`${f}.jsonl`, events.map((e) => JSON.stringify(e)).join('\n'));
  return [`${f}.reply`, `${f}.jsonl`];
}
const go = (b, reply, { events, exit = '0', killed = '0', pre = '3' } = {}) => {
  const [r, s] = files(reply, events);
  return run({ argv: ['JAVA-1', r, s, exit, killed, pre], env, fetchImpl: b.fetchImpl });
};
const MOVE = '\n```move\n{"status":"review","role":"reviewer","expectedVersion":99}\n```';

describe('officium-final-reply', () => {
  test('post and move: one comment, read-back sha256 equal, then one move with the current version and position 0', async () => {
    const b = board();
    const reply = `  the review${MOVE}\n`;
    const { ok, line } = await go(b, reply);
    assert.equal(ok, true);
    assert.equal(line.outcome, 'posted, moved');
    assert.equal(line.sha256, sha(reply.trim()));
    assert.equal(line.moved, true);
    assert.equal(b.ops().filter((o) => o === 'cards.comment').length, 1);
    const move = b.calls.find((c) => c.operation === 'cards.move').params;
    assert.deepEqual(move, { projectId: PROJECT, cardId: 'JAVA-1', expectedVersion: 7, position: 0, status: 'review', role: 'reviewer' });
  });
  test('the token goes only in the Authorization header', async () => {
    const b = board();
    const { line } = await go(b, `x${MOVE}`);
    assert.ok(b.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
    assert.ok(!JSON.stringify(line).includes(TOKEN));
  });
  test('empty-reply, failed-turn (turn.failed, no turn event, exit 1) and killed post nothing', async () => {
    for (const [reply, opts, word] of [
      ['  ', {}, 'empty-reply'],
      ['x', { events: [{ type: 'turn.failed' }] }, 'failed-turn'],
      ['x', { events: [] }, 'failed-turn'],
      ['x', { exit: '1' }, 'failed-turn'],
      ['x', { killed: '1' }, 'killed'],
    ]) {
      const b = board();
      assert.equal((await go(b, reply, opts)).line.outcome, word);
      assert.ok(!b.ops().includes('cards.comment') && !b.ops().includes('cards.move'));
    }
  });
  test('over-cap: 100,001 characters are refused, exactly 100,000 are posted', async () => {
    const over = board();
    assert.equal((await go(over, 'x'.repeat(100001))).line.outcome, 'over-cap');
    assert.ok(!over.ops().includes('cards.comment'));
    const exact = board();
    assert.equal((await go(exact, 'x'.repeat(100000))).line.outcome, 'posted, no move');
  });
  test('model-posted: the comment count rose from 3 to 4, so nothing is posted', async () => {
    const b = board({ comments: [1, 2, 3, 4].map((i) => ({ id: `c${i}`, text: 't' })) });
    assert.equal((await go(b, 'x')).line.outcome, 'model-posted');
    assert.ok(!b.ops().includes('cards.comment'));
  });
  test('a failed post and a read-back mismatch make no move', async () => {
    const failed = board({ postError: true });
    assert.equal((await go(failed, `x${MOVE}`)).line.outcome, 'post-failed');
    assert.ok(!failed.ops().includes('cards.move'));
    const mismatch = board({ mangle: true });
    assert.equal((await go(mismatch, `x${MOVE}`)).line.outcome, 'readback-mismatch');
    assert.ok(!mismatch.ops().includes('cards.move'));
  });
  test('no move block: posted, no move', async () => {
    const b = board();
    assert.equal((await go(b, 'only a review')).line.outcome, 'posted, no move');
    assert.ok(!b.ops().includes('cards.move'));
  });
  test('a refused move (contract_unmet, version_conflict) keeps the post, is not retried and carries the error', async () => {
    for (const error of ['contract_unmet', 'version_conflict']) {
      const b = board({ moveError: error });
      const { line } = await go(b, `x${MOVE}`);
      assert.equal(line.outcome, 'posted, move refused');
      assert.match(line.error, new RegExp(error));
      assert.equal(b.ops().filter((o) => o === 'cards.move').length, 1);
      assert.equal(b.ops().filter((o) => o === 'cards.comment').length, 1);
    }
  });
  test('--count prints the comment count', async () => {
    assert.deepEqual((await run({ argv: ['--count', 'JAVA-1'], env, fetchImpl: board().fetchImpl })).line, { comments: 3 });
  });
  test('an I/O failure (board down, no token) is not a decision', async () => {
    const down = await go(board({ status: 503 }), 'x');
    assert.equal(down.ok, false);
    assert.match(down.reason, /503/);
    const [r, s] = files('x');
    const none = await run({ argv: ['JAVA-1', r, s, '0', '0', '3'], env: { ...env, OFFICIUM_MCP_TOKEN: '', OFFICIUM_MCP_TOKEN_FILE: join(dir, 'missing') }, fetchImpl: board().fetchImpl });
    assert.equal(none.ok, false);
  });
});
