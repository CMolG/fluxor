// officium-heartbeat-setup.mjs against a stub server (JAVA-2150): created, already present, the
// API down, a refused gate. Ports are assigned by the OS (port 0).
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { codeOf, setup } from '../scripts/officium-heartbeat-setup.mjs';

const dirs = [];
const tokenFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'hb-setup-'));
  dirs.push(dir);
  return join(dir, 'sub', 'heartbeat-token');
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const COMMAND = `curl -X POST x -d '{"code":"abcd1234efgh","machine":"m"}'`;

/** A stub Officium: `routes` maps "METHOD path" to a handler (req, body) -> [status, json]. */
async function stub(routes) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ route: `${req.method} ${req.url}`, auth: req.headers.authorization, body });
      const [status, payload] = (routes[`${req.method} ${req.url}`] ?? (() => [404, {}]))(req, body);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const envFor = (url, file, extra = {}) => ({ OFFICIUM_API_URL: url, OFFICIUM_HEARTBEAT_TOKEN_FILE: file, OFFICIUM_MACHINE: 'box', ...extra });

test('codeOf reads the code out of the setup command, escaped or not', () => {
  assert.equal(codeOf(COMMAND), 'abcd1234efgh');
  assert.equal(codeOf('x -d "{\\"code\\":\\"zzzz9999\\"}"'), 'zzzz9999');
  assert.equal(codeOf('nothing here'), null);
  assert.equal(codeOf(undefined), null);
});

test('creates the token: setup, redeem, a 0600 file, nothing printed', async () => {
  const api = await stub({
    'POST /officium/v1/heartbeat/setup': () => [200, { command: COMMAND }],
    'POST /officium/v1/heartbeat/tokens/redeem': () => [200, { token: 'tok-secret' }],
  });
  const file = tokenFile();
  const out = await setup({ env: envFor(api.url, file, { OFFICIUM_LOCAL_TOKEN: 'local' }) });
  api.close();
  assert.equal(out.ok, true);
  assert.ok(!out.message.includes('tok-secret'));
  assert.equal(readFileSync(file, 'utf8').trim(), 'tok-secret');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(api.seen[0].auth, 'Bearer local');
  assert.deepEqual(JSON.parse(api.seen[1].body), { code: 'abcd1234efgh', machine: 'box' });
});

test('keeps a token that still works and calls nothing else', async () => {
  const api = await stub({ 'POST /officium/v1/heartbeat': () => [200, {}] });
  const file = tokenFile();
  const env = envFor(api.url, file, { OFFICIUM_HEARTBEAT_TOKEN: 'old-token' });
  const out = await setup({ env });
  api.close();
  assert.equal(out.ok, true);
  assert.deepEqual(api.seen.map((s) => s.route), ['POST /officium/v1/heartbeat']);
  assert.equal(api.seen[0].auth, 'Bearer old-token');
});

test('a token the server refuses is replaced', async () => {
  const api = await stub({
    'POST /officium/v1/heartbeat': () => [401, {}],
    'POST /officium/v1/heartbeat/setup': () => [200, { command: COMMAND }],
    'POST /officium/v1/heartbeat/tokens/redeem': () => [200, { token: 'fresh' }],
  });
  const file = tokenFile();
  const out = await setup({ env: envFor(api.url, file, { OFFICIUM_HEARTBEAT_TOKEN: 'stale' }) });
  api.close();
  assert.equal(out.ok, true);
  assert.equal(readFileSync(file, 'utf8').trim(), 'fresh');
});

test('a 401 from setup names OFFICIUM_LOCAL_TOKEN and writes nothing', async () => {
  const api = await stub({ 'POST /officium/v1/heartbeat/setup': () => [401, {}] });
  const file = tokenFile();
  const out = await setup({ env: envFor(api.url, file) });
  api.close();
  assert.equal(out.ok, false);
  assert.match(out.message, /OFFICIUM_LOCAL_TOKEN/);
  assert.throws(() => statSync(file));
});

test('a refused code and a server that is down both fail cleanly', async () => {
  const api = await stub({
    'POST /officium/v1/heartbeat/setup': () => [200, { command: COMMAND }],
    'POST /officium/v1/heartbeat/tokens/redeem': () => [410, {}],
  });
  const refused = await setup({ env: envFor(api.url, tokenFile()) });
  api.close();
  assert.equal(refused.ok, false);
  assert.match(refused.message, /410/);

  const down = await setup({ env: envFor(api.url, tokenFile()) });
  assert.equal(down.ok, false);
  assert.match(down.message, /cannot reach/);
});
