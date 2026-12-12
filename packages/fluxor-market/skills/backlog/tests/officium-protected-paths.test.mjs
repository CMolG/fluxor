// officium-protected-paths.mjs against a fake API (card://JAVA-2159): the paths a branch changed are reported with the
// heartbeat token, the verdict is the server's, and every failure fails closed (exit non-zero, no verdict).
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { reportPaths } from '../scripts/officium-protected-paths.mjs';

const PROJECT = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'sekrit-token-789';

let server;
let base;
let reply;
const seen = [];
const dir = mkdtempSync(join(tmpdir(), 'protected-paths-reader-'));
const configPath = join(dir, 'backlog.json');
const pathsFile = join(dir, 'paths.txt');

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || '{}') });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(configPath, JSON.stringify({ project: { id: PROJECT } }));
  writeFileSync(pathsFile, '.harness/rules/x.md\nsrc/a.ts\n');
});
after(() => server.close());

const env = (extra = {}) => ({
  OFFICIUM_API_URL: base, OFFICIUM_HEARTBEAT_TOKEN: TOKEN, OFFICIUM_BACKLOG_CONFIG: configPath,
  AUTOLOOP_CARD: 'JAVA-1', AUTOLOOP_CHANGED_PATHS_FILE: pathsFile, AUTOLOOP_CHANGED_PATHS_TRUNCATED: '0',
  AUTOLOOP_CHANGED_HEAD: 'abc123', ...extra,
});

describe('reportPaths', () => {
  test('held: the verdict and request come from the server, the paths go with the token', async () => {
    reply = { status: 200, body: { held: true, request: 'protected: .harness/rules/x.md (rules)' } };
    const out = await reportPaths({ env: env() });
    assert.deepEqual(out, { ok: true, held: true, request: 'protected: .harness/rules/x.md (rules)' });
    const call = seen.at(-1);
    assert.equal(call.url, `/officium/v1/projects/${PROJECT}/cards/JAVA-1/changed-paths`);
    assert.equal(call.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(call.body, { paths: ['.harness/rules/x.md', 'src/a.ts'], truncated: false, head: 'abc123' });
  });

  test('not held', async () => {
    reply = { status: 200, body: { held: false } };
    assert.deepEqual(await reportPaths({ env: env() }), { ok: true, held: false, request: null });
  });

  test('truncated is forwarded', async () => {
    reply = { status: 200, body: { held: true, request: 'unreadable' } };
    await reportPaths({ env: env({ AUTOLOOP_CHANGED_PATHS_TRUNCATED: '1' }) });
    assert.equal(seen.at(-1).body.truncated, true);
  });

  test('server down, refused, no verdict, no token, no paths file all fail closed', async () => {
    const down = await reportPaths({ env: env({ OFFICIUM_API_URL: 'http://127.0.0.1:1' }) });
    assert.equal(down.ok, false);
    reply = { status: 401 };
    assert.equal((await reportPaths({ env: env() })).ok, false);
    reply = { status: 200, body: {} };
    assert.equal((await reportPaths({ env: env() })).ok, false);
    assert.equal((await reportPaths({ env: env({ OFFICIUM_HEARTBEAT_TOKEN: '', OFFICIUM_HEARTBEAT_TOKEN_FILE: join(dir, 'none') }) })).ok, false);
    assert.equal((await reportPaths({ env: env({ AUTOLOOP_CHANGED_PATHS_FILE: join(dir, 'none') }) })).ok, false);
  });
});

describe('the command as the loop runs it', () => {
  const script = fileURLToPath(new URL('../scripts/officium-protected-paths.mjs', import.meta.url));
  const runIt = (extra) => promisify(execFile)(process.execPath, [script], { env: { ...process.env, ...env(extra) } })
    .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));

  test('held prints exactly one JSON line the loop reads, with the request', async () => {
    reply = { status: 200, body: { held: true, request: 'protected: src/a.ts' } };
    const out = await runIt();
    assert.equal(out.code, 0);
    assert.deepEqual(JSON.parse(out.stdout.trim()), { held: true, request: 'protected: src/a.ts' });
  });

  test('allowed prints held false; a refusing server exits non-zero with no verdict line', async () => {
    reply = { status: 200, body: { held: false } };
    assert.deepEqual(JSON.parse((await runIt()).stdout.trim()), { held: false });
    reply = { status: 500 };
    const failed = await runIt();
    assert.notEqual(failed.code, 0);
    assert.equal(failed.stdout.trim(), '');
  });
});
