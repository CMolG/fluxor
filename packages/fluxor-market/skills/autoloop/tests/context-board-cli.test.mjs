// End to end against a FAKE app-server (a node script speaking STDIO JSONL): no network, no real codex.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';

const CLI = fileURLToPath(new URL('../scripts/context-board.mjs', import.meta.url));

const FAKE = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const mode = process.env.FAKE_MODE || 'ok';
const seen = [];
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line); seen.push(m.method);
  if (mode === 'hang') return;
  if (m.method === 'initialize') return out({ id: m.id, result: {} });
  if (m.method === 'thread/start') {
    if (!m.params.ephemeral || !m.params.cwd || 'projectId' in m.params) return out({ id: m.id, error: { message: 'bad thread/start' } });
    out({ id: 99, method: 'mcpServer/elicitation/request', params: {} }); // must be declined, not approved
    return out({ id: m.id, result: { thread: { id: 'T1' } } });
  }
  if (m.method === 'mcpServer/tool/call') {
    const { server, tool, arguments: a } = m.params;
    if (server !== 'officium') return out({ id: m.id, error: { message: 'wrong server' } });
    if (mode === 'down') return out({ id: m.id, result: { isError: true, content: [{ type: 'text', text: 'connector down' }] } });
    const ops = [{ mode: 'read', key: 'cards.get', summary: 'Read a card' }, { mode: 'write', key: 'cards.move', summary: 'Move' }, { mode: 'read', key: 'discover', summary: 'List' }];
    const SEND = '2026-01-02T00:00:00Z';
    const finding = 'Findings:\\n| id | severity | class | where | finding | confidence |\\n| F1 | P0 | x | a.js:1 | bad | high |';
    const text = tool === 'discover'
      ? { operations: a.filter ? ops.filter((o) => o.key === a.filter).map((o) => ({ ...o, schema: { scoped: true } })) : ops }
      : a.operation === 'cards.needsHuman' ? []
      : { key: 'K-1', title: 'T', status: 'todo', version: 2, blocked: false, phase: 'build', description: 'd', blockedBy: [], comments: [{ id: 'c1', cardId: 'x', author: 'rev', text: finding, createdAt: SEND, updatedAt: SEND, parentId: null }], reviewReturns: [{ id: 'r1', at: SEND, by: 'rev', role: 'reviewer', from: 'review', to: 'todo', reasons: ['x'], commentId: 'c1', severity: 'P0' }], reviewOutcomes: [] };
    return out({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(text) }] } });
  }
  if (m.method === 'skills/list') return out({ id: m.id, result: { data: [{ cwd: m.params.cwds[0], errors: [], skills: [{ name: 's', path: '/p', enabled: false, scope: 'user' }] }] } });
  out({ id: m.id, error: { message: 'unexpected ' + m.method } });
});`;

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxboard-cli-'));
  mkdirSync(join(dir, '.harness', 'config'), { recursive: true });
  writeFileSync(join(dir, '.harness', 'config', 'backlog.json'), JSON.stringify({ mcpServer: 'officium', project: { id: 'P-1' } }));
  writeFileSync(join(dir, 'fake.cjs'), FAKE);
  return dir;
};
const cli = (dir, args, mode = 'ok') =>
  spawnSync(process.execPath, [CLI, '--cwd', dir, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, FAKE_MODE: mode, CONTEXT_BOARD_APP_SERVER_CMD: JSON.stringify([process.execPath, join(dir, 'fake.cjs')]) },
  });

describe('context-board CLI', () => {
  const dir = setup();
  test('index, schema, card views and skills answer one JSON line', () => {
    assert.deepEqual(JSON.parse(cli(dir, ['index']).stdout), { cards: ['get', 'move'], discover: [] });
    assert.deepEqual(JSON.parse(cli(dir, ['schema', 'cards.get']).stdout).schema, { scoped: true });
    const review = JSON.parse(cli(dir, ['card', 'K-1', 'review']).stdout);
    assert.equal(review.sendBacks[0].sendBackComment.id, 'c1');
    assert.deepEqual(review.sendBacks[0].remediation.findingIds, ['F1']);
    assert.equal(JSON.parse(cli(dir, ['skills']).stdout).skills[0].enabled, false);
  });
  test('ready answers a state, exit 0', () => {
    const r = cli(dir, ['ready', 'K-1']);
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).state, 'ready');
    assert.equal(JSON.parse(r.stdout).ready, true);
  });
  test('ready alone reads AUTOLOOP_CARD', () => {
    const fake = JSON.stringify([process.execPath, join(dir, 'fake.cjs')]);
    const r = spawnSync(process.execPath, [CLI, '--cwd', dir, 'ready'], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, AUTOLOOP_CARD: 'K-1', CONTEXT_BOARD_APP_SERVER_CMD: fake } });
    assert.equal(JSON.parse(r.stdout).key, 'K-1');
  });
  test('a down connector is indeterminate with exit 3', () => {
    const r = cli(dir, ['ready', 'K-1'], 'down');
    assert.equal(r.status, 3);
    assert.equal(JSON.parse(r.stdout).state, 'indeterminate');
    assert.equal(JSON.parse(r.stdout).ready, null);
  });
  test('a hung server ends by the deadline', () => {
    const r = cli(dir, ['--timeout', '600', 'index'], 'hang');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /timed out/);
  });
  test('usage errors exit 2', () => {
    assert.equal(cli(dir, ['card', 'K-1', 'nonsense']).status, 2);
    assert.equal(cli(dir, []).status, 2);
  });
});
