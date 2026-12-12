import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main, entriesOf, sessionReport } from '../scripts/officium-usage.mjs';

const project = 'f19786f3-8046-4f4e-9fbe-2e3810c04872';
const call = (key = 'ABC-1', id = 'x') => [
  { type: 'custom_tool_call', name: 'exec', call_id: id, input: 'await tools.exec_command({cmd:"node .harness/skills/autoloop/scripts/autoloop.mjs claim ' + key + '"})' },
  { type: 'custom_tool_call_output', call_id: id, output: JSON.stringify({ exit_code: 0, output: 'claimed ' + key + '\n' }) },
];
function rollout(...events) {
  return [
    ['session_meta', { id: 'thread', cli_version: 'test' }],
    ['turn_context', { model: 'gpt-6.1-sol', effort: 'medium' }],
    ...events.map(p => ['response_item', p]),
    ['event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 25, reasoning_output_tokens: 3 } } }],
  ].map(([type, payload], n) => JSON.stringify({ type, payload, timestamp: new Date(1700000000000 + n * 1000).toISOString() })).join('\n');
}
function card(...events) {
  return sessionReport({ main: entriesOf(rollout(...events), project), project }).tracks.at(-1).card;
}

test('a single successful loop claim survives delegation and nested tool output', () => {
  const [request, result] = call();
  assert.equal(card(request, result), 'ABC-1');
  assert.equal(card(request, { ...result, output: [{ text: result.output }] }), 'ABC-1');
});
test('failed, mismatched and multiple claims never turn guesses into evidence', () => {
  const [request, result] = call();
  assert.equal(card(request), null);
  assert.equal(card(request, { ...result, output: [{ text: 123 }] }), null);
  assert.equal(sessionReport({ main: entriesOf('null\n' + rollout(...call()), project), project }).tracks[0].card, 'ABC-1');
  assert.equal(card(request, { ...result, call_id: 'other' }), null);
  assert.equal(card(request, { ...result, output: JSON.stringify({ exit_code: 1, output: 'claimed ABC-1\n' }) }), null);
  assert.equal(card(request, call('ABC-2')[1]), null);
  assert.equal(card(...call(), ...call('ABC-2', 'y')), null);
  assert.equal(card(...call('ABC-1@review')), null);
});
test('a direct card start wins over a prior local claim', () => {
  const direct = { ...call()[0], call_id: 'y', input: 'tools.mcp__officium__query({operation:"cards.move",params:{cardId:"ABC-2",status:"doing"}})' };
  assert.equal(card(...call(), direct), 'ABC-2');
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'usage-closure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json'), path = join(dir, 'rollout.jsonl');
  writeFileSync(config, JSON.stringify({ project: { id: project } }));
  writeFileSync(path, rollout());
  const env = { OFFICIUM_USAGE_TOKEN: 'never-persist-this', OFFICIUM_API_URL: 'http://localhost:18001',
    OFFICIUM_BACKLOG_CONFIG: config, OFFICIUM_USAGE_DIR: join(dir, 'pending'), OFFICIUM_QUOTA_DIR: dir,
    AUTOLOOP_SLOT: '1', AUTOLOOP_RUN_PROVIDER: 'codex', AUTOLOOP_PICK: 'ABC-1', AUTOLOOP_CHECKPOINT: 'ABC-1',
    AUTOLOOP_CONTEXT_DIR: dir, AUTOLOOP_SESSION_ID: 'launch-1' };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 201 }; });
  return { dir, env, sent, send: (session = 'thread') => main(env, JSON.stringify({ session_id: session, transcript_path: path })) };
}
test('only a matching confirmed launch can supply a missing pickup', async t => {
  const { dir, env, sent, send } = fixture(t);
  await send();
  writeFileSync(join(dir, 'claimed-launch-1.json'), JSON.stringify({ key: 'ABC-1' }));
  await send();
  writeFileSync(join(dir, 'claimed-launch-1.json'), '{');
  await send();
  env.AUTOLOOP_PICK = 'ABC-2';
  await send();
  assert.deepEqual(sent.map(r => r.tracks[0].card), [null, 'ABC-1', null, null]);
  assert.ok(sent[1].seq > sent[0].seq);
});
test('a metered ephemeral worker is counted once, separate from the parent, with failures left unknown', async t => {
  const { dir, sent, send } = fixture(t);
  const one = { id: 'a', at: '2023-11-14T22:13:21.000Z', model: 'gpt-6-luna', usage: { input: 50, cachedInput: 30, output: 6 } };
  writeFileSync(join(dir, 'officium-agent-thread.jsonl'), [one, one, { ...one, id: 'b', usage: null }].map(x => JSON.stringify(x)).join('\n'));
  await send();
  const tracks = sent[0].tracks;
  assert.equal(tracks.length, 3);
  assert.deepEqual(tracks.map(x => x.tokensIn + x.cachedTokensIn + x.tokensOut), [125, 56, 0]);
  assert.equal(tracks[2].usage, 'unknown');
});
test('an HTTP rejection persists metadata only and the next success drains the original session', async t => {
  const { env, sent, send } = fixture(t);
  globalThis.fetch.mock.mockImplementationOnce(async () => ({ status: 503, ok: false }));
  await assert.rejects(send(), /503/);
  const files = readdirSync(env.OFFICIUM_USAGE_DIR, { recursive: true }).filter(x => x.endsWith('.json'));
  assert.equal(files.length, 1);
  assert.doesNotMatch(readFileSync(join(env.OFFICIUM_USAGE_DIR, files[0]), 'utf8'), /never-persist-this|rollout.jsonl|token_count/);
  await send('next');
  assert.deepEqual(sent.map(r => r.session).sort(), ['next', 'thread']);
  assert.equal(readdirSync(env.OFFICIUM_USAGE_DIR, { recursive: true }).filter(x => x.endsWith('.json')).length, 0);
});

test('a conflicting or damaged receipt vetoes historical fallback', async t => {
  const { dir, env, sent, send } = fixture(t);
  writeFileSync(join(dir, 'rollout.jsonl'), rollout(...call()));
  for (const value of ['{"key":null}', '{"key":"ABC-2"}', '{', '']) {
    writeFileSync(join(dir, 'claimed-launch-1.json'), value);
    await send();
  }
  assert.deepEqual(sent.map(r => r.tracks[0].card), [null, null, null, null]);
  const [request, result] = call('ABC-2', 'y');
  assert.equal(card(...call(), request, { ...result, output: 'claimed ABC-2\n' }), null);
});
