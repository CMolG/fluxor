// The launch-time context helper: provider-authorized manifests read without a model turn, stored private per scope
// outside the worktree, and the env/args/catalog a launcher passes to one real child.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeInitManifest, contextControl, loadManifest, manifestFile, manifestId, meterTranscript, readClaudeManifest,
  readCodexManifest, storeManifest, workerContext,
} from '../scripts/lib/context-launch.mjs';

const skill = (dir, name, description) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`);
};

function world({ git = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ctx-launch-'));
  const cwd = join(root, 'repo');
  const home = join(root, 'home');
  const stateDir = join(root, 'state');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  if (git) execFileSync('git', ['init', '-q'], { cwd });
  skill(join(cwd, '.claude/skills/alpha'), 'alpha', 'Reviews database migrations');
  skill(join(home, '.claude/skills/beta'), 'beta', 'Writes release notes');
  return { root, cwd, home, stateDir, ctx: { stateDir, fs: (p) => p } };
}

describe('contextControl', () => {
  test('claude gets the char budget env, 300 by default', () => {
    assert.deepEqual(contextControl('claude-code', {}), { env: { SLASH_COMMAND_TOOL_CHAR_BUDGET: '300' }, args: [] });
    assert.equal(contextControl('claude-code', { claudeBudget: 500 }).env.SLASH_COMMAND_TOOL_CHAR_BUDGET, '500');
  });
  test('codex passes a flag only when the client is known to support it', () => {
    assert.deepEqual(contextControl('codex', {}), { env: {}, args: [] });
    assert.deepEqual(contextControl('codex', { features: 'x\nomit_skill_descriptions  stable\n' }).args, ['--enable', 'omit_skill_descriptions']);
    assert.deepEqual(contextControl('local', { features: 'omit_skill_descriptions', maxContextTokens: true }).args,
      ['--enable', 'omit_skill_descriptions', '-c', 'skills.max_context_tokens=200']);
  });
  test('rejects a nonsense budget', () => {
    assert.throws(() => contextControl('claude-code', { claudeBudget: 0 }));
    assert.throws(() => contextControl('codex', { maxContextTokens: -1 }));
  });
});

describe('readers', () => {
  const init = JSON.stringify({ type: 'system', subtype: 'init', apiKeySource: 'secret', skills: ['alpha', 'p:x'], plugins: [{ name: 'p', path: '/a', secret: 's' }], tools: ['Bash'] });
  test('init parsing keeps only skills and plugins', () => {
    const m = claudeInitManifest(`noise\n${init}\n`);
    assert.deepEqual(Object.keys(m), ['skills', 'plugins']);
    assert.equal(JSON.stringify(m).includes('secret'), false);
    assert.throws(() => claudeInitManifest('{"type":"result"}'), /init row/);
  });
  test('claude read uses the print-mode /context command and the persistence flag only when listed', () => {
    const calls = [];
    const run = (cmd, args) => { calls.push(args); return args[0] === '--help' ? { status: 0, stdout: '--no-session-persistence' } : { status: 0, stdout: init }; };
    readClaudeManifest({ cwd: '/x', run, bin: 'claude' });
    assert.deepEqual(calls[1], ['-p', '--verbose', '--output-format', 'stream-json', '--no-session-persistence', '/context']);
    const old = (c, a) => { calls.push(a); return a[0] === '--help' ? { status: 0, stdout: '' } : { status: 0, stdout: init }; };
    readClaudeManifest({ cwd: '/x', run: old, bin: 'claude' });
    assert.equal(calls.at(-1).includes('--no-session-persistence'), false);
  });
  test('claude read failure never echoes output', () => {
    const run = (c, a) => (a[0] === '--help' ? { status: 0, stdout: '' } : { status: 1, stdout: 'TOKEN=abc', stderr: 'TOKEN=abc' });
    assert.throws(() => readClaudeManifest({ cwd: '/x', run }), (e) => !/abc/.test(e.message));
  });
  test('codex read needs the board seam and parses its JSON', () => {
    const native = (_cmd, args) => { assert.match(args[0], /context-board\.mjs$/); return { status: 0, stdout: '{"skills":[]}' }; };
    assert.deepEqual(readCodexManifest({ cwd: '/x', run: native }), { skills: [] });
    let seen;
    const run = (c, a) => { seen = a; return { status: 0, stdout: '{"skills":["a"]}' }; };
    assert.deepEqual(readCodexManifest({ cwd: '/x', run, contextBoard: '/b/context-board.mjs' }), { skills: ['a'] });
    assert.deepEqual(seen, ['/b/context-board.mjs', '--cwd', '/x', 'skills']);
  });
});

describe('scoped store', () => {
  const m = { skills: [{ name: 'b' }, { name: 'a' }], plugins: [] };
  test('private mode, content id independent of order, round trip', () => {
    const w = world({ git: false });
    const scope = { checkout: w.cwd, client: 'claude', role: 'author', unit: 'JAVA-1' };
    const file = manifestFile({ root: w.stateDir, checkout: w.cwd, client: 'claude', role: 'author', unit: 'JAVA-1' });
    storeManifest(file, scope, m);
    assert.equal(statSync(file).mode & 0o077, 0);
    assert.equal(statSync(join(file, '..')).mode & 0o077, 0);
    assert.deepEqual(loadManifest(file, scope), m);
    assert.equal(manifestId(m), manifestId({ skills: [...m.skills].reverse(), plugins: [] }));
  });
  test('author and reviewer are separate files and cross-scope reads are rejected', () => {
    const w = world({ git: false });
    const f = (role) => manifestFile({ root: w.stateDir, checkout: w.cwd, client: 'claude', role, unit: 'JAVA-1' });
    assert.notEqual(f('author'), f('reviewer'));
    const scope = { checkout: w.cwd, client: 'claude', role: 'author', unit: 'JAVA-1' };
    storeManifest(f('author'), scope, m);
    for (const bad of [{ role: 'reviewer' }, { unit: 'JAVA-2' }, { client: 'codex' }, { checkout: '/other' }]) {
      assert.throws(() => loadManifest(f('author'), { ...scope, ...bad }), /scope mismatch/);
    }
  });
  test('an edited manifest fails its content id', () => {
    const w = world({ git: false });
    const scope = { checkout: w.cwd, client: 'claude', role: 'r', unit: 'u' };
    const file = manifestFile({ root: w.stateDir, checkout: w.cwd, client: 'claude', role: 'r', unit: 'u' });
    storeManifest(file, scope, m);
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    rec.manifest.skills.push({ name: 'evil' });
    writeFileSync(file, JSON.stringify(rec));
    assert.throws(() => loadManifest(file, scope), /content id/);
  });
});

describe('workerContext', () => {
  const base = (w) => ({ cwd: w.cwd, title: 'review database migrations', role: 'author', provider: 'claude-code', home: w.home });

  test('stores the enabled manifest in the git common dir and points the child at it', async () => {
    const w = world();
    const readManifest = async () => ({ skills: ['alpha', 'beta', { name: 'off', enabled: false }, 'cloudy'] });
    const r = await workerContext(w.ctx, { n: 3 }, { ...base(w), readManifest });
    assert.equal(r.source, 'provider');
    assert.match(r.manifestFile, /\/\.git\/autoloop-context\//);
    assert.equal(r.env.AUTOLOOP_SKILLS_MANIFEST, r.manifestFile);
    assert.equal(r.env.AUTOLOOP_CLIENT, 'claude');
    assert.equal(r.env.AUTOLOOP_SESSION_FILE, `${w.stateDir}/slot-3.child.json`);
    assert.match(r.env.AUTOLOOP_CONTEXT_DIR, /slot-3[\\/][0-9a-f]{20}$/);
    assert.equal(r.env.AUTOLOOP_CHECKOUT, w.cwd);
    assert.equal(r.env.SLASH_COMMAND_TOOL_CHAR_BUDGET, '300');
    assert.match(r.catalog, /project:alpha/);
    assert.match(r.catalog, /user:beta/);
    assert.equal(r.catalog.includes('off'), false);
    assert.match(r.catalog, /natively.*cloudy/);
    assert.equal(JSON.stringify(JSON.parse(readFileSync(r.manifestFile, 'utf8')).manifest).includes('off'), false);
  });

  test('a failing reader falls back to project skills and sets no manifest env', async () => {
    const w = world();
    const r = await workerContext(w.ctx, 1, { ...base(w), readManifest: async () => { throw new Error('boom'); } });
    assert.equal(r.source, 'fallback');
    assert.equal(r.manifestFile, null);
    assert.equal('AUTOLOOP_SKILLS_MANIFEST' in r.env, false);
    assert.match(r.catalog, /project:alpha/);
    assert.equal(r.catalog.includes('beta'), false);
  });

  test('codex without a board configured falls back and adds no unsupported flags', async () => {
    const w = world();
    const r = await workerContext(w.ctx, 2, { ...base(w), provider: 'codex' });
    assert.equal(r.source, 'fallback');
    assert.deepEqual(r.args, []);
    assert.equal(r.env.AUTOLOOP_CLIENT, 'codex');
  });

  test('codex controls come back as args when supported', async () => {
    const w = world();
    const r = await workerContext(w.ctx, 2, { ...base(w), provider: 'codex', readManifest: async () => ({ skills: ['alpha'] }), controls: { features: 'omit_skill_descriptions', maxContextTokens: true } });
    assert.deepEqual(r.args, ['--enable', 'omit_skill_descriptions', '-c', 'skills.max_context_tokens=200']);
  });

  test('author and reviewer of one unit keep separate manifests; a ttl reuses only the same scope', async () => {
    const w = world();
    let reads = 0;
    const readManifest = async () => { reads++; return { skills: ['alpha'] }; };
    const a = await workerContext(w.ctx, 1, { ...base(w), readManifest, ttlMs: 60_000 });
    const rv = await workerContext(w.ctx, 2, { ...base(w), role: 'reviewer', readManifest, ttlMs: 60_000 });
    assert.notEqual(a.manifestFile, rv.manifestFile);
    const again = await workerContext(w.ctx, 1, { ...base(w), readManifest, ttlMs: 60_000 });
    assert.equal(again.source, 'cached');
    assert.equal(reads, 2);
  });

  test('outside git the supervisor state dir holds the store', async () => {
    const w = world({ git: false });
    const r = await workerContext(w.ctx, 1, { ...base(w), readManifest: async () => ({ skills: ['alpha'] }) });
    assert.ok(r.manifestFile.startsWith(w.stateDir));
  });
});

describe('meterTranscript', () => {
  test('claude prefers the child file session over an unrelated env id', () => {
    const w = world({ git: false });
    const cfg = join(w.root, 'claude');
    const real = (p) => execFileSync('node', ['-e', 'console.log(require("fs").realpathSync(process.argv[1]))', p], { encoding: 'utf8' }).trim();
    const dir = join(cfg, 'projects', real(w.cwd).replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'child-id.jsonl'), '');
    writeFileSync(join(dir, 'env-id.jsonl'), '');
    const sessionFile = join(w.stateDir, 'slot-1.child.json');
    writeFileSync(sessionFile, JSON.stringify({ sessionId: 'child-id' }));
    const got = meterTranscript({ client: 'claude', env: { AUTOLOOP_SESSION_ID: 'env-id' }, checkout: w.cwd, sessionFile, configDir: cfg });
    assert.ok(got.endsWith('child-id.jsonl'));
  });
  test('codex falls back to the thread of the child streamFile when the env lacks CODEX_THREAD_ID', () => {
    const w = world({ git: false });
    const codexHome = join(w.root, 'codex');
    const day = join(codexHome, 'sessions/2026/12/10');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-t-abc-123.jsonl'), '');
    const stream = join(w.stateDir, 'slot-1.codex.x.jsonl');
    writeFileSync(stream, `${JSON.stringify({ type: 'thread.started', thread_id: 'abc-123' })}\n`);
    const sessionFile = join(w.stateDir, 'slot-1.child.json');
    writeFileSync(sessionFile, JSON.stringify({ streamFile: stream }));
    assert.ok(meterTranscript({ client: 'codex', env: {}, checkout: w.cwd, sessionFile, home: codexHome }).endsWith('-abc-123.jsonl'));
    assert.equal(meterTranscript({ client: 'codex', env: {}, checkout: w.cwd, sessionFile: join(w.stateDir, 'none.json'), home: codexHome }), null);
  });
});
