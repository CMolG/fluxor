import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanClone } from '../scripts/clone.mjs';
import { autoloopOverrides, backlogOverrides, mkconfig } from '../scripts/mkconfig.mjs';
import { apiEnv, dbName, freePort, killable, plan } from '../scripts/stack.mjs';
import { getBearer } from '../scripts/token.mjs';

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

test('the trial clone has no commit after the base and only the local bare remote', () => {
  const root = mkdtempSync(join(tmpdir(), 'pg-clone-'));
  const pool = join(root, 'pool');
  mkdirSync(pool);
  git(pool, 'init', '-q', '-b', 'main');
  git(pool, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const base = git(pool, 'rev-parse', 'HEAD');
  git(pool, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'later');
  const bare = cleanClone({ clonePath: join(root, 'clone'), poolRepo: pool, sha: base, runDir: join(root, 'run'), key: 'K-1' });
  assert.equal(git(join(root, 'clone'), 'rev-list', '--all', '--count'), '1');
  assert.equal(git(join(root, 'clone'), 'rev-parse', 'HEAD'), base);
  assert.deepEqual(git(join(root, 'clone'), 'remote', '-v').split('\n').map((l) => l.split(/\s+/)[1]), [bare, bare]);
  assert.match(git(bare, 'branch', '--list'), /bench\/K-1/);
  assert.equal(git(pool, 'log', '--oneline').split('\n').length, 2);
});

const PROD = 'https://javadaba.com';
test('overrides remove every production URL and change no other key', () => {
  const backlog = { provider: 'officium', mcpUrl: `${PROD}/api/officium/mcp`, boardUrl: `${PROD}/officium/app`, project: { id: 'p', name: 'Javadaba' }, keyPrefix: 'JAVA', machineName: 'M', sprints: true, other: 1 };
  const b = backlogOverrides(backlog, { projectId: 'x', keyPrefix: 'BN', apiUrl: 'http://localhost:20001' });
  assert.deepEqual(b.project, { id: 'x', name: 'Benchmark' });
  assert.equal(b.apiUrl, 'http://localhost:20001');
  assert.equal(b.other, 1);
  const cfg = { slots: 6, liaison: {}, remoteSwitch: {}, preflight: {}, env: { TURBO_CACHE_DIR: 'x', KEEP: '1' }, claude: { args: ['--a'] }, keep: true };
  const a = autoloopOverrides(cfg, { key: 'K', runDir: '/r', mcpConfigPath: '/r/mcp.json' });
  assert.equal(a.liaison, undefined);
  assert.equal(a.preflight, undefined);
  assert.deepEqual(a.env, { KEEP: '1' });
  assert.deepEqual(a.claude.args, ['--a', '--strict-mcp-config', '--mcp-config', '/r/mcp.json']);
  assert.equal(a.worktreePrefix, 'bench-');
  assert.equal(a.keep, true);
});

test('mkconfig writes the files and the MCP config holds only the local Officium', () => {
  const root = mkdtempSync(join(tmpdir(), 'pg-mk-'));
  const cfgDir = join(root, 'clone/.harness/config');
  mkdirSync(cfgDir, { recursive: true });
  writeFileSync(join(cfgDir, 'backlog.json'), JSON.stringify({ mcpUrl: `${PROD}/mcp` }));
  writeFileSync(join(cfgDir, 'autoloop.json'), JSON.stringify({ env: {}, claude: { args: [] } }));
  mkconfig({ clone: join(root, 'clone'), key: 'K', projectId: 'p', keyPrefix: 'BN', apiUrl: 'http://localhost:20001', runDir: join(root, 'run'), bearer: 'tok' });
  const mcp = JSON.parse(readFileSync(join(root, 'run/mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['officium']);
  assert.equal(mcp.mcpServers.officium.url, 'http://localhost:20001/officium/mcp');
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'clone/.harness/fluxor.json'), 'utf8')), { declined: true });
  const deny = JSON.parse(readFileSync(join(root, 'clone/.claude/settings.local.json'), 'utf8')).permissions.deny;
  assert.ok(deny.includes('Read(.harness/golden/**)') && deny.some((r) => r.includes('/proving-ground/heldout/')));
  for (const f of ['clone/.harness/config/autoloop.json', 'run/mcp.json']) assert.ok(!readFileSync(join(root, f), 'utf8').includes('javadaba.com'));
});

test('the stack: every URL local, forbidden ports skipped, kill only recorded pids under the run', async () => {
  const p = plan({ runId: '2026-11-21-full-03', runDir: '/r', repo: '/repo', apiPort: 20000, webPort: 20001, pgUrlBase: 'jdbc:postgresql://localhost:5432' });
  assert.equal(p.db, dbName('2026-11-21-full-03'));
  assert.equal(p.db, 'pg_2026_11_21_full_03');
  assert.equal(JSON.stringify(p).includes('javadaba.com'), false);
  assert.equal(apiEnv({ port: 20000, db: 'd', pgUrlBase: 'x' }).JAVADABA_OAUTH_ISSUER, 'http://localhost:20000');
  assert.equal(await freePort(8088, { listen: async () => true, forbidden: new Set([8088, 8089]) }), 8090);
  const cwd = (pid) => ({ 1: '/r/api', 2: '/home/other', 3: null })[pid] ?? null;
  assert.deepEqual(killable([1, 2, 3], '/r', '/repo', cwd), [1]);
});

test('the bearer flow follows the request sequence and returns the token', async () => {
  const calls = [];
  const doFetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push(path);
    const res = (body, status = 200, headers = {}) => ({ ok: status < 400, status, headers: new Headers(headers), json: async () => body, text: async () => JSON.stringify(body) });
    if (path.endsWith('/dev-login')) return res({}, 200, { 'set-cookie': 'jdb_session=abc; Path=/' });
    if (path.endsWith('/register')) return res({ client_id: 'cid' });
    if (path.endsWith('/authorize')) {
      const q = new URL(url).searchParams;
      assert.equal(q.get('code_challenge_method'), 'S256');
      assert.equal(q.get('resource'), 'http://localhost:20000/officium/mcp');
      return res({}, 302, { location: '/oauth/consent?request=req1' });
    }
    if (path.endsWith('/decision')) return res({ redirectTo: 'http://127.0.0.1:1/callback?code=c1' });
    assert.equal(init.body.get('code'), 'c1');
    return res({ access_token: 'A', refresh_token: 'R' });
  };
  const t = await getBearer({ api: 'http://localhost:20000', doFetch });
  assert.deepEqual([t.accessToken, t.refreshToken], ['A', 'R']);
  assert.equal(calls.length, 5);
});

import { startProxy } from '../scripts/proxy.mjs';
import { seed } from '../scripts/seed.mjs';

test('the recording proxy refuses and records a non-loopback host', async () => {
  const p = await startProxy();
  const { request } = await import('node:http');
  await new Promise((ok) => request({ host: '127.0.0.1', port: Number(new URL(p.url).port), method: 'CONNECT', path: 'javadaba.com:443' }).on('connect', (res) => { assert.equal(res.statusCode, 403); ok(); }).end());
  assert.deepEqual(p.forbidden(), ['javadaba.com']);
  p.stop();
});

test('seed creates the project, runs the steps, then imports the cards', async () => {
  const ops = [];
  const doFetch = async (_u, init) => {
    const { operation, params } = JSON.parse(init.body).params.arguments;
    ops.push([operation, params]);
    return { ok: true, json: async () => ({ result: { structuredContent: { id: 'p1' } } }) };
  };
  await seed({ api: 'http://localhost:1', token: 't', keyPrefix: 'PGAB', markdown: '# md', steps: [['profiles.activate', { id: 'x' }]], doFetch });
  assert.deepEqual(ops.map((o) => o[0]), ['projects.create', 'profiles.activate', 'backlog.importMarkdown']);
  assert.equal(ops[2][1].projectId, 'p1');
});
