// The real element here is Git: the worker CLI, two sessions and a local bare remote.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publishRepair } from '../scripts/lib/repair-publication.mjs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/autoloop.mjs', import.meta.url));
const key = 'APP-42', reason = 'tests-missing-or-red';
const original = 'export const answer = 41;', fixed = 'export const answer = 42;';
const check = ['node', '--test', 'answer.test.mjs'];

function patchFile(path, before, after) {
  const count = (lines) => lines.length ? '1,' + lines.length : '0,0';
  return ['diff --git a/' + path + ' b/' + path, ...(before.length ? [] : ['new file mode 100644']), '--- ' + (before.length ? 'a/' + path : '/dev/null'),
    '+++ b/' + path, '@@ -' + count(before) + ' +' + count(after) + ' @@',
    ...before.map((s) => '-' + s), ...after.map((s) => '+' + s), ''].join('\n');
}
const fix = patchFile('answer.mjs', [original], [fixed]);
const extra = (name, count) => patchFile(name, [], Array.from({ length: count }, (_, i) => '// observation ' + i));

function world(t, settings = {}, initial = original) {
  const dir = mkdtempSync(join(tmpdir(), 'autoloop-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bare = join(dir, 'origin.git'), repo = join(dir, 'repo'), harness = join(dir, 'harness');
  mkdirSync(join(harness, 'config'), { recursive: true });
  writeFileSync(join(harness, 'config/autoloop.json'), JSON.stringify(settings));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'global'),
    GIT_AUTHOR_NAME: 'Local tester', GIT_AUTHOR_EMAIL: 'tester@example.test', GIT_COMMITTER_NAME: 'Local tester',
    GIT_COMMITTER_EMAIL: 'tester@example.test', HARNESS_DIR: harness, AUTOLOOP_TARGET: 'control', AUTOLOOP_SESSION_ID: 'reviewer' };
  for (const name of ['NODE_TEST_CONTEXT', 'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CLAUDE_PROJECT_DIR', 'AUTOLOOP_TOOL_TIER']) delete env[name];
  const run = (cmd, args, cwd = repo, more = {}) => spawnSync(cmd, args, { cwd, env: { ...env, ...more }, encoding: 'utf8' });
  const git = (args, cwd = repo) => {
    const r = run('git', args, cwd);
    assert.equal(r.status, 0, 'git ' + args.join(' ') + '\n' + r.stderr);
    return r.stdout.trim();
  };
  git(['init', '-q', '--bare', bare], dir);
  git(['init', '-q', '-b', 'control', repo], dir);
  git(['remote', 'add', 'origin', bare]);
  writeFileSync(join(repo, 'answer.mjs'), initial + '\n');
  writeFileSync(join(repo, 'answer.test.mjs'), "import assert from 'node:assert/strict';\nimport { answer } from './answer.mjs';\nassert.equal(answer, 42);\n");
  git(['add', '.']); git(['commit', '-qm', 'Initial state']); git(['push', '-q', 'origin', 'control']);
  git(['switch', '-qc', 'wt/' + key]);
  writeFileSync(join(repo, 'feature.txt'), 'published work\n');
  git(['add', 'feature.txt']); git(['commit', '-qm', 'Published change (' + key + ')']);
  const source = git(['rev-parse', 'HEAD']);
  const call = (args, extraEnv = {}) => run(process.execPath, [cli, '--root', repo, '--json', ...args], repo, extraEnv);
  const published = call(['publish', key], { AUTOLOOP_SESSION_ID: 'author' });
  assert.equal(published.status, 0, published.stderr);
  git(['switch', '-q', 'control']);
  const integrate = (step, args = [], extraEnv = {}) => {
    const r = call(['integrate', key, step, ...args], extraEnv);
    assert.doesNotThrow(() => JSON.parse(r.stdout), r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const merge = (env) => { const r = integrate('merge', [], env); assert.equal(r.code, 0, r.error); return r; };
  const repair = (patch, cmd = check, finding = reason, env = {}) => {
    const file = join(dir, 'repair.diff');
    writeFileSync(file, patch);
    return integrate('repair', ['--reason', finding, '--patch', file, '--', ...cmd], env);
  };
  const remote = (branch) => git(['rev-parse', 'refs/heads/' + branch], bare);
  return { dir, repo, env, source, git, run, integrate, merge, repair, remote, control: remote('control') };
}

test('a reviewer repairs a real red at exactly three files and 80 lines; only its tested commit reaches control', (t) => {
  const w = world(t);
  w.merge();
  assert.equal(w.run(check[0], check.slice(1)).status, 1);
  const example = ["import assert from 'node:assert/strict';", "import { answer } from './answer.mjs';",
    ...Array.from({ length: 37 }, (_, i) => 'assert.equal(answer + ' + i + ', ' + (42 + i) + ');')];
  const patch = fix + patchFile('addition.test.mjs', [], example) + patchFile('subtraction.test.mjs', [], example.map((s) => s.replace(/answer \+ (\d+), (\d+)/, (_, n) => 'answer - ' + n + ', ' + (42 - Number(n)))));
  const proof = w.repair(patch, ['node', '--test']);
  assert.equal(proof.code, 0, JSON.stringify(proof));
  assert.equal(proof.files.length, 3); assert.equal(proof.additions + proof.deletions, 80);
  assert.deepEqual(proof.command, ['node', '--test']); assert.equal(proof.source, w.source);
  assert.equal(w.integrate('push').head, proof.head);
  assert.equal(w.remote('control'), proof.head); assert.equal(w.remote('wt/' + key), w.source);
  t.diagnostic(JSON.stringify({ author: w.source, control: w.control, verifiedCandidate: proof.head }));
});

for (const [name, patch, finding, message] of [
  ['four files', fix + extra('one.txt', 1) + extra('two.txt', 1) + extra('three.txt', 1), reason, /4 files/],
  ['81 added plus deleted lines', fix + extra('fixture.txt', 79), reason, /81 lines/],
  ['another blocking finding', fix, reason + ',design-or-ux', /sole/],
  ['a changed baseline', fix + extra('.ci/expected.txt', 1), reason, /scope/],
]) {
  test(name + ' goes back without changing either published branch or the worktree', (t) => {
    const w = world(t);
    w.merge();
    const base = w.git(['rev-parse', 'HEAD']);
    assert.match(w.repair(patch, check, finding).error, message);
    assert.equal(w.git(['rev-parse', 'HEAD']), base); assert.equal(w.git(['status', '--porcelain']), '');
    assert.equal(w.integrate('push').code, 1);
    w.merge();
    assert.match(w.repair(fix).error, /already used/);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

test('failing affected tests survive abort as a spent attempt; a partial change never reaches control', (t) => {
  const w = world(t);
  w.merge();
  const failure = w.repair(extra('fixture.txt', 1));
  assert.match(failure.error, /tests failed/); assert.match(failure.output, /41|42/);
  assert.equal(w.integrate('push').code, 1);
  assert.equal(w.integrate('abort').code, 0);
  assert.equal(w.git(['rev-parse', 'HEAD']), w.control);
  w.merge(); assert.match(w.repair(fix).error, /already used/);
});

test('the protected-path decision sees author and reviewer paths and the separate candidate hash', (t) => {
  const gate = 'node -e "const fs=require(\'node:fs\'); const p=fs.readFileSync(process.env.AUTOLOOP_CHANGED_PATHS_FILE,\'utf8\'); console.log(JSON.stringify({held:p.includes(\'answer.mjs\') && p.includes(\'feature.txt\'),request:process.env.AUTOLOOP_CHANGED_HEAD}))"';
  const w = world(t, { protectedPaths: { command: gate } });
  w.merge(); const held = w.repair(fix);
  assert.equal(held.code, 5, JSON.stringify(held)); assert.match(held.request, /^[a-f\d]{40,64}$/);
  assert.notEqual(held.request, w.source); assert.equal(w.remote('control'), w.control);
});

test('the original session and read-only sessions cannot repair; a fresh session in the same slot can', (t) => {
  const w = world(t);
  const author = { AUTOLOOP_SESSION_ID: 'author' };
  w.merge(author); assert.match(w.repair(fix, check, reason, author).error, /independent/);
  w.merge(); assert.match(w.repair(fix, check, reason, { AUTOLOOP_TOOL_TIER: 'comment' }).error, /read-only/);
  assert.equal(w.repair(fix).code, 0);
});

test('manual commits before or after a repair have no passing receipt for push', (t) => {
  const w = world(t);
  w.merge(); w.git(['commit', '--allow-empty', '-qm', 'Unverified edit']);
  assert.equal(w.integrate('push').code, 1);
  w.merge(); assert.equal(w.repair(fix).code, 0);
  w.git(['commit', '--allow-empty', '-qm', 'Unverified follow-up']);
  assert.equal(w.integrate('push').code, 1); assert.equal(w.remote('control'), w.control);
});

for (const moved of ['control', 'wt/' + key]) {
  test('a concurrent advance of ' + moved + ' requires fresh verification', (t) => {
    const w = world(t);
    w.merge(); assert.equal(w.repair(fix).code, 0);
    const tip = w.git(['commit-tree', w.remote(moved) + '^{tree}', '-p', w.remote(moved), '-m', 'Concurrent work']);
    w.git(['push', 'origin', tip + ':refs/heads/' + moved]);
    assert.match(w.integrate('push').error, /moved/); assert.equal(w.remote(moved), tip);
  });
}

test('an unchanged successful review uses the existing integration path', (t) => {
  const w = world(t, {}, fixed);
  w.merge();
  assert.equal(w.run(check[0], check.slice(1)).status, 0);
  assert.equal(w.integrate('push').code, 0);
  assert.equal(w.git(['merge-base', '--is-ancestor', w.source, w.remote('control')]), '');
});

test('missing test coverage can be supplied without an implementation edit', (t) => {
  const w = world(t);
  // This author revision implements the outcome but only has an unrelated smoke check.
  w.git(['switch', '-q', 'wt/' + key]);
  writeFileSync(join(w.repo, 'answer.mjs'), fixed + '\n');
  writeFileSync(join(w.repo, 'answer.test.mjs'), "import './answer.mjs';\n");
  w.git(['commit', '-qam', 'Implement the answer']); w.git(['push', '-q', 'origin', 'wt/' + key]);
  w.merge();
  const test = ["import assert from 'node:assert/strict';", "import { answer } from './answer.mjs';", 'assert.equal(answer, 42);'];
  const proof = w.repair(patchFile('answer-contract.test.mjs', [], test), ['node', '--test']);
  assert.equal(proof.code, 0, proof.error); assert.deepEqual(proof.files, ['answer-contract.test.mjs']);
  assert.equal(w.integrate('push').head, proof.head);
});

for (const [name, patch, cmd, expected] of [
  ['a no-op in place of a test', fix, ['true'], /test suite/],
  ['a skipped test', fix + patchFile('more.test.mjs', [], ["import test from 'node:test';", "test.skip('contract', () => {});"]), check, /assertions/],
  ['a weakened assertion', patchFile('answer.test.mjs',
    ["import assert from 'node:assert/strict';", "import { answer } from './answer.mjs';", 'assert.equal(answer, 42);'],
    ["import assert from 'node:assert/strict';", "import { answer } from './answer.mjs';", 'assert.ok(answer);']), check, /assertions/],
]) {
  test(name + ' cannot clear a finding', (t) => {
    const w = world(t); w.merge();
    assert.match(w.repair(patch, cmd).error, expected);
    assert.equal(w.remote('control'), w.control); assert.equal(w.integrate('push').code, 1);
  });
}

test('untracked inputs cannot make a repair pass, and the reviewer keeps the local file', (t) => {
  const w = world(t); w.merge();
  writeFileSync(join(w.repo, 'local-only.mjs'), 'export const input = true;\n');
  assert.match(w.repair(fix).error, /Untracked/);
  assert.match(w.git(['status', '--porcelain']), /local-only.mjs/); assert.equal(w.remote('control'), w.control);
});

test('a Node selection without a passing test cannot certify a repair', (t) => {
  const w = world(t); w.merge();
  const skips = ["import test from 'node:test';", "test('only test', function (t) { t.skip(); });"];
  // The skipped suite existed before this review, so it is absent from the proposed diff.
  w.git(['switch', '-q', 'wt/' + key]);
  writeFileSync(join(w.repo, 'existing.test.mjs'), skips.join('\n') + '\n');
  w.git(['add', '.']); w.git(['commit', '-qm', 'Existing skipped test']); w.git(['push', '-q', 'origin', 'wt/' + key]);
  w.merge();
  const failure = w.repair(fix, ['node', '--test', 'existing.test.mjs']);
  assert.equal(failure.code, 1, JSON.stringify(failure));
  assert.equal(w.integrate('push').code, 1);
});

test('two reviewing worktrees competing for one revision can consume exactly one attempt', async (t) => {
  const w = world(t), second = join(w.dir, 'second');
  w.git(['worktree', 'add', '-q', '--detach', second, 'control']); w.merge();
  const merge = w.run(process.execPath, [cli, '--root', second, '--json', 'integrate', key, 'merge'], second, { AUTOLOOP_SESSION_ID: 'second reviewer' });
  assert.equal(merge.status, 0, merge.stderr);
  const patch = join(w.dir, 'shared.diff'); writeFileSync(patch, fix);
  const attempt = async (repo, session) => {
    const args = [cli, '--root', repo, '--json', 'integrate', key, 'repair', '--reason', reason, '--patch', patch, '--', ...check];
    try { return JSON.parse((await promisify(execFile)(process.execPath, args, { cwd: repo, env: { ...w.env, AUTOLOOP_SESSION_ID: session } })).stdout); }
    catch (error) { return JSON.parse(error.stdout); }
  };
  const results = await Promise.all([attempt(w.repo, 'reviewer'), attempt(second, 'second reviewer')]);
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 1]);
  assert.match(results.find((r) => r.code === 1).error, /already used/);
  assert.equal(w.remote('control'), w.control);
});

test('a second reason supplied as another CLI flag cannot use the test-only repair', (t) => {
  const w = world(t); w.merge();
  const file = join(w.dir, 'fix.diff'); writeFileSync(file, fix);
  const result = w.integrate('repair', ['--reason', reason, '--reason', 'acceptance-unmet', '--patch', file, '--', ...check]);
  assert.match(result.error, /sole/);
  assert.equal(w.integrate('push').code, 1);
});

for (const cmd of [
  ['vitest', 'list', 'answer.test.mjs'], ['vitest', 'run', '--passWithNoTests'],
  ['jest', '--listTests'], ['pytest', '--collect-only'], ['pytest', '--co'],
  ['./mvnw', 'test', '-DskipTests'], ['./mvnw', 'verify', '-Dmaven.test.skip=true'],
  ['go', 'test', '-run', '^$'], ['cargo', 'test', '--no-run'],
  ['dotnet', 'test', '--list-tests'], ['./gradlew', 'test', '--dry-run'],
  ['pnpm', 'test', '--', '--listTests'], ['node', '--test', '--test-name-pattern=absent'],
]) {
  test('discovery or unproven runner cannot certify: ' + cmd.join(' '), (t) => {
    const w = world(t); w.merge();
    assert.equal(w.repair(fix, cmd).code, 1);
    assert.equal(w.integrate('push').code, 1);
    assert.equal(w.remote('control'), w.control);
    assert.equal(w.remote('wt/' + key), w.source);
    assert.match(w.repair(fix).error, /already used/);
  });
}

for (const [name, before, after] of [
  ['multiline expected value', 'assert.equal(answer,\n  42);', 'assert.equal(answer,\n  41);'],
  ['indirect expected value', 'const expected = 42;\nassert.equal(answer, expected);', 'const expected = 41;\nassert.equal(answer, expected);'],
]) {
  test(name + ' cannot weaken the existing contract', (t) => {
    const w = world(t);
    w.git(['switch', '-q', 'wt/' + key]);
    const prefix = ["import assert from 'node:assert/strict';", "import { answer } from './answer.mjs';"];
    writeFileSync(join(w.repo, 'answer.test.mjs'), [...prefix, before].join('\n') + '\n');
    w.git(['commit', '-qam', 'Existing contract']); w.git(['push', '-q', 'origin', 'wt/' + key]);
    const source = w.remote('wt/' + key);
    w.merge();
    assert.equal(w.repair(patchFile('answer.test.mjs', [...prefix, ...before.split('\n')], [...prefix, ...after.split('\n')])).code, 1);
    assert.equal(w.integrate('push').code, 1);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), source);
  });
}

for (const message of ['', ", 'answer contract'"]) {
test('changing an imported expectation helper fails closed' + message, (t) => {
  const w = world(t);
  w.git(['switch', '-q', 'wt/' + key]);
  writeFileSync(join(w.repo, 'expected.mjs'), 'export const expected = 42;\n');
  writeFileSync(join(w.repo, 'answer.test.mjs'), "import assert from 'node:assert/strict';\nimport { answer } from './answer.mjs';\nimport { expected } from './expected.mjs';\nassert.equal(answer, expected" + message + ");\n");
  w.git(['add', '.']); w.git(['commit', '-qm', 'Indirect expectation']); w.git(['push', '-q', 'origin', 'wt/' + key]);
  const source = w.remote('wt/' + key); w.merge();
  assert.equal(w.repair(patchFile('expected.mjs', ['export const expected = 42;'], ['export const expected = 41;'])).code, 1);
  assert.equal(w.integrate('push').code, 1);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), source);
});

}

for (const branch of ['wt/' + key, 'control']) {
  test('movement of ' + branch + ' inside pre-push cannot publish a stale repair', (t) => {
    const w = world(t); w.merge();
    assert.equal(w.repair(fix).code, 0);
    const tree = w.git(['rev-parse', w.remote(branch) + '^{tree}']);
    // Build a substantive concurrent revision in a separate index, without disturbing the candidate.
    const index = join(w.dir, 'concurrent-index');
    const env = { GIT_INDEX_FILE: index };
    for (const args of [['read-tree', tree], ['update-index', '--add', '--cacheinfo', '100644', w.git(['rev-parse', 'HEAD:feature.txt']), 'concurrent.txt']]) {
      assert.equal(w.run('git', args, w.repo, env).status, 0);
    }
    const changedTree = w.run('git', ['write-tree'], w.repo, env).stdout.trim();
    const tip = w.git(['commit-tree', changedTree, '-p', w.remote(branch), '-m', 'Concurrent substantive revision']);
    const hook = join(w.repo, '.git/hooks/pre-push');
    writeFileSync(hook, '#!/bin/sh\ngit -c core.hooksPath=/dev/null push -q origin ' + tip + ':refs/heads/' + branch + '\n');
    w.git(['config', 'core.hooksPath', join(w.repo, '.git/hooks')]);
    assert.equal(w.run('chmod', ['+x', hook]).status, 0);
    assert.equal(w.integrate('push').code, 1);
    assert.equal(w.remote(branch), tip);
    assert.equal(w.remote(branch === 'control' ? 'wt/' + key : 'control'), branch === 'control' ? w.source : w.control);
  });
}

test('a transport without atomic ref verification refuses repaired publication', (t) => {
  const w = world(t); w.merge();
  assert.equal(w.repair(fix).code, 0);
  w.git(['remote', 'set-url', 'origin', 'file://' + join(w.dir, 'origin.git')]);
  assert.match(w.integrate('push').error, /no atomic author-ref verification/);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
});

// card://JAVA-3040: preserve contracts in every Node-discovered filename family.
for (const name of ['test-answer.mjs', 'answer-test.mjs', 'answer_test.mjs', 'test.mjs',
  'test/answer.mjs', 'answer.test.mjs', 'test-answer.js', 'test-answer.cjs',
  'test-answer.ts', 'test-answer.mts', 'test-answer.cts']) {
  test('an existing executable contract stays immutable: ' + name, (t) => {
    const w = world(t);
    w.git(['switch', '-q', 'wt/' + key]);
    writeFileSync(join(w.repo, 'answer.test.mjs'), "import './answer.mjs';\n");
    const commonjs = /\.(?:cjs|cts)$/.test(name);
    const before = commonjs ? ["require('node:assert/strict').equal(41, 42);"] :
      ["import assert from 'node:assert/strict';", "import { answer } from '" + (name.includes('/') ? '../' : './') + "answer.mjs';", 'assert.equal(answer, 42);'];
    mkdirSync(join(w.repo, name.includes('/') ? 'test' : '.'), { recursive: true });
    writeFileSync(join(w.repo, name), before.join('\n') + '\n');
    w.git(['add', '.']); w.git(['commit', '--allow-empty', '-qm', 'Published executable contract']); w.git(['push', '-q', 'origin', 'wt/' + key]);
    const source = w.remote('wt/' + key); w.merge();
    const red = w.run('node', ['--test']);
    assert.equal(red.status, 1, red.stdout + red.stderr);
    assert.match(red.stdout, /41|42/);
    const after = before.map((line) => line.replace(', 42)', ', 41)'));
    const result = w.repair(patchFile(name, before, after), ['node', '--test']);
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.equal(w.integrate('push').code, 1);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), source);
  });
}

// card://JAVA-3040: dry-run does not execute receive-side hooks.
for (const hookName of ['pre-receive', 'update']) {
  test('a repaired publication refuses a remote that rejects in ' + hookName, (t) => {
    const w = world(t); w.merge();
    assert.equal(w.repair(fix).code, 0);
    const hook = join(w.dir, 'origin.git/hooks', hookName);
    writeFileSync(hook, '#!/bin/sh\necho "policy refuses publication" >&2\nexit 1\n');
    assert.equal(w.run('chmod', ['+x', hook]).status, 0);
    const rejected = w.run('git', ['push', 'origin', 'HEAD:refs/heads/control']);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /policy refuses publication/);
    const result = w.integrate('push');
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

for (const name of ['test-answer.mjs', 'answer-test.mjs', 'answer_test.mjs', 'test.mjs', 'test/answer.mjs']) {
  test('a valid implementation fix retains the discovered contract: ' + name, (t) => {
    const w = world(t);
    w.git(['switch', '-q', 'wt/' + key]);
    mkdirSync(join(w.repo, 'test'), { recursive: true });
    w.git(['mv', 'answer.test.mjs', name]);
    if (name.includes('/')) writeFileSync(join(w.repo, name), "import assert from 'node:assert/strict';\nimport { answer } from '../answer.mjs';\nassert.equal(answer, 42);\n");
    w.git(['add', '.']); w.git(['commit', '-qm', 'Publish discovered contract']); w.git(['push', '-q', 'origin', 'wt/' + key]);
    const source = w.remote('wt/' + key); w.merge();
    assert.equal(w.run('node', ['--test']).status, 1);
    const result = w.repair(fix, ['node', '--test', './' + name]);
    assert.equal(result.code, 0, JSON.stringify(result));
    assert.equal(w.integrate('push').head, result.head);
    assert.equal(w.remote('wt/' + key), source);
  });
}

test('a discovered contract with indirect expectations refuses even an implementation-only edit', (t) => {
  const w = world(t);
  w.git(['switch', '-q', 'wt/' + key]);
  writeFileSync(join(w.repo, 'test-contract.mjs'), "import assert from 'node:assert/strict';\nimport { answer } from './answer.mjs';\nconst expected = 42;\nassert.equal(answer, expected);\n");
  w.git(['add', '.']); w.git(['commit', '-qm', 'Publish indirect discovered contract']); w.git(['push', '-q', 'origin', 'wt/' + key]);
  const source = w.remote('wt/' + key); w.merge();
  assert.match(w.repair(fix).error, /Unsupported assertion semantics/);
  assert.equal(w.integrate('push').code, 1);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), source);
});

for (const input of ['../test-outside.mjs', '/tmp/answer.test.mjs', '*.test.mjs', 'answer.mjs', 'missing.test.mjs']) {
  test('unclassified test input refuses: ' + input, (t) => {
    const w = world(t); w.merge();
    assert.equal(w.repair(fix, ['node', '--test', input]).code, 1);
    assert.equal(w.integrate('push').code, 1);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

for (const hookName of ['post-receive', 'post-update', 'proc-receive', 'reference-transaction', 'push-to-checkout']) {
  test('unsupported receive policy is never bypassed: ' + hookName, (t) => {
    const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
    writeFileSync(join(w.dir, 'origin.git/hooks', hookName), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const result = w.integrate('push');
    assert.equal(result.code, 1, JSON.stringify(result)); assert.match(result.error, /receive policy/);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

test('receive policy uses the remote custom hooksPath', (t) => {
  const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
  const hooks = join(w.dir, 'custom-hooks'); mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-receive'), '#!/bin/sh\necho "custom policy refuses" >&2\nexit 1\n', { mode: 0o755 });
  w.git(['config', 'core.hooksPath', hooks], join(w.dir, 'origin.git'));
  assert.equal(w.run('git', ['push', 'origin', 'HEAD:refs/heads/control']).status, 1);
  assert.match(w.integrate('push').error, /receive policy/);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
});

// card://JAVA-3040: receive-pack resolves relative hook paths inside the bare receiver.
for (const hookName of ['pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update', 'push-to-checkout', 'reference-transaction']) {
  test('relative receive policy preserves both refs: ' + hookName, (t) => {
    const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
    const bare = join(w.dir, 'origin.git'), hooks = join(bare, 'policy-hooks');
    mkdirSync(hooks);
    writeFileSync(join(hooks, hookName), '#!/bin/sh\necho "relative policy refuses" >&2\nexit 1\n', { mode: 0o755 });
    w.git(['config', 'core.hooksPath', 'policy-hooks'], bare);
    if (['pre-receive', 'update', 'reference-transaction'].includes(hookName)) {
      const rejected = w.run('git', ['push', 'origin', 'HEAD:refs/heads/control']);
      assert.notEqual(rejected.status, 0, rejected.stderr);
      assert.match(rejected.stderr, /relative policy refuses/);
    }
    const result = w.integrate('push');
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.match(result.error, new RegExp('receive policy hook ' + hookName));
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

test('relative receive policy installed by pre-push preserves both refs', (t) => {
  const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
  const bare = join(w.dir, 'origin.git'), hooks = join(bare, 'policy-hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(w.repo, '.git/hooks/pre-push'), '#!/bin/sh\ngit --git-dir="' + bare + '" config core.hooksPath policy-hooks\n', { mode: 0o755 });
  const result = w.integrate('push');
  assert.equal(result.code, 1, JSON.stringify(result)); assert.match(result.error, /receive policy hook pre-receive/);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
});

for (const setting of ['receive.maxInputSize', 'receive.denyNonFastForwards', 'transfer.fsckObjects']) {
  test('unsupported receive configuration refuses: ' + setting, (t) => {
    const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
    w.git(['config', setting, setting.endsWith('Size') ? '1' : 'true'], join(w.dir, 'origin.git'));
    if (setting.endsWith('Size')) assert.equal(w.run('git', ['push', 'origin', 'HEAD:refs/heads/control']).status, 1);
    assert.match(w.integrate('push').error, /receive configuration/);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

test('receive policy installed by pre-push is checked again before the ref transaction', (t) => {
  const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
  const hook = join(w.repo, '.git/hooks/pre-push');
  writeFileSync(hook, '#!/bin/sh\ngit --git-dir="' + join(w.dir, 'origin.git') + '" config receive.denyNonFastForwards true\n', { mode: 0o755 });
  assert.match(w.integrate('push').error, /receive configuration/);
  assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
});

for (const setting of ['remote.origin.receivepack', 'remote.origin.pushurl']) {
  test('an unsupported receive route refuses: ' + setting, (t) => {
    const w = world(t); w.merge(); assert.equal(w.repair(fix).code, 0);
    const value = setting.endsWith('receivepack') ? 'git receive-pack' : join(w.dir, 'origin.git');
    w.git(['config', '--add', setting, value]);
    if (setting.endsWith('pushurl')) w.git(['config', '--add', setting, value]);
    const result = w.integrate('push');
    assert.equal(result.code, 1, JSON.stringify(result)); assert.match(result.error, /unsupported/);
    assert.equal(w.remote('control'), w.control); assert.equal(w.remote('wt/' + key), w.source);
  });
}

test('receive hook inspection maps Git paths to the filesystem of the worker process', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'autoloop-hook-map-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'pre-receive'), '#!/bin/sh\nexit 1\n');
  const git = (args) => {
    if (args.includes('check-ref-format') || args.includes('merge-base')) return { status: 0, stdout: '' };
    if (args[0] === 'config' || args.includes('config')) return { status: 1, stdout: '' };
    if (args[0] === 'remote') return { status: 0, stdout: '/git-side/remote.git' };
    if (args.includes('--is-bare-repository')) return { status: 0, stdout: 'true' };
    if (args.includes('--git-path')) return { status: 0, stdout: '/git-side/remote.git/hooks/pre-receive' };
    assert.fail('Unexpected Git operation: ' + args.join(' '));
  };
  const result = publishRepair(git, { remote: 'origin', target: 'control', key, verifiedRepair: 'candidate',
    repairSource: 'source', repairControl: 'control', fs: (path) => {
      assert.equal(path, '/git-side/remote.git/hooks/pre-receive');
      return join(dir, 'pre-receive');
    } });
  assert.equal(result.code, 1); assert.match(result.error, /receive policy hook pre-receive/);
});
