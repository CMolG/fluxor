// officium-claim.mjs against a fake API: a held claim, a refused one with its holder, a release, and the failures.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimUnit } from '../scripts/officium-claim.mjs';

const PROJECT = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'sekrit-token-789';

let server;
let base;
let reply;
const seen = [];
const dir = mkdtempSync(join(tmpdir(), 'officium-claim-'));
const configPath = join(dir, 'backlog.json');

before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.status === 204 ? '' : JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(configPath, JSON.stringify({ project: { id: PROJECT } }));
});
after(() => server.close());

const env = () => ({ OFFICIUM_API_URL: base, OFFICIUM_HEARTBEAT_TOKEN: TOKEN, OFFICIUM_BACKLOG_CONFIG: configPath });
const run = (argv) => claimUnit({ env: env(), argv });

describe('claimUnit', () => {
  test('a claim the server grants exits 0 and sends the machine and card with the token', async () => {
    reply = { status: 200, body: { key: 'PROJ-9', held: true, holder: 'host-loop-1' } };
    assert.deepEqual(await run(['claim', 'PROJ-12', '--machine', 'host-loop-1']), { exit: 0, line: { held: true, key: 'PROJ-9', holder: 'host-loop-1' } });
    const last = seen.at(-1);
    assert.equal(last.method, 'POST');
    assert.equal(last.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(JSON.parse(last.body), { machine: 'host-loop-1', card: 'PROJ-12' });
  });

  test('another machine holding the unit exits 2 and names the holder', async () => {
    reply = { status: 409, body: { key: 'PROJ-9', held: false, holder: 'host-loop-2' } };
    assert.deepEqual(await run(['claim', 'PROJ-12', '--machine', 'host-loop-1']), { exit: 2, line: { held: false, key: 'PROJ-9', holder: 'host-loop-2' } });
  });

  test('a release is a DELETE of the card with the machine and exits 0', async () => {
    reply = { status: 204 };
    assert.equal((await run(['release', 'PROJ-12', '--machine', 'host-loop-1'])).exit, 0);
    const last = seen.at(-1);
    assert.equal(last.method, 'DELETE');
    assert.equal(last.url, `/officium/v1/projects/${PROJECT}/autoloop/claims/PROJ-12?machine=host-loop-1`);
  });

  test('a configured apiUrl is the server when OFFICIUM_API_URL is unset', async () => {
    const withApi = join(dir, 'backlog-api.json');
    writeFileSync(withApi, JSON.stringify({ project: { id: PROJECT }, apiUrl: `${base}/` }));
    reply = { status: 200, body: { key: 'PROJ-9', held: true, holder: 'host-loop-1' } };
    const before = seen.length;
    const e = { OFFICIUM_HEARTBEAT_TOKEN: TOKEN, OFFICIUM_BACKLOG_CONFIG: withApi };
    assert.equal((await claimUnit({ env: e, argv: ['claim', 'PROJ-12', '--machine', 'host-loop-1'] })).exit, 0);
    assert.equal(seen.length, before + 1);
    assert.equal(seen.at(-1).url, `/officium/v1/projects/${PROJECT}/autoloop/claims`);
  });

  test('an apiUrl officiumApi rejects falls back to production, never fetched here', async () => {
    const bad = join(dir, 'backlog-bad.json');
    writeFileSync(bad, JSON.stringify({ project: { id: PROJECT }, apiUrl: 'javascript:x' }));
    const urls = [];
    const fetchImpl = async (url) => { urls.push(url); throw new Error('offline'); };
    const e = { OFFICIUM_HEARTBEAT_TOKEN: TOKEN, OFFICIUM_BACKLOG_CONFIG: bad };
    await claimUnit({ env: e, argv: ['claim', 'PROJ-12', '--machine', 'host-loop-1'], fetchImpl });
    assert.deepEqual(urls, [`https://javadaba.com/api/officium/v1/projects/${PROJECT}/autoloop/claims`]);
  });

  test('every failure exits 1 with a reason and no holder', async () => {
    reply = { status: 500 };
    const r = await run(['claim', 'PROJ-12', '--machine', 'host-loop-1']);
    assert.equal(r.exit, 1);
    assert.equal(r.line.held, false);
    assert.match(r.reason, /500/);
    assert.match((await run(['claim'])).reason, /usage/);
    assert.match((await run(['claim', 'PROJ-12'])).reason, /no machine/);
  });
});
