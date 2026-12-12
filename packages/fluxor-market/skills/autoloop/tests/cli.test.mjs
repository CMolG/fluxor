// The worker's side of the CLI, end to end on a scratch repository: two slots claim different
// cards, an author publishes and parks, a reviewer integrates.
import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../scripts/autoloop.mjs', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'autoloop-cli-'));
const gitconfig = join(base, 'gitconfig');
writeFileSync(gitconfig, '[user]\n\tname = Loop Test\n\temail = loop@example.com\n[init]\n\tdefaultBranch = main\n');
const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', AUTOLOOP_TARGET: 'cb' };
delete env.CLAUDE_PROJECT_DIR;
delete env.AUTOLOOP_SLOT;
for (const name of ['AUTOLOOP_RUN_MODEL', 'AUTOLOOP_RUN_EFFORT', 'AUTOLOOP_RUN_ROLE']) delete env[name];

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const cli = (cwd, slot, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, AUTOLOOP_SLOT: String(slot) }, encoding: 'utf8' });

test('help needs no repository', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { cwd: base, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /integrate <KEY> merge\|push\|abort/);
});

test('claim, begin, publish, done, integrate', () => {
  const bare = join(base, 'remote.git');
  spawnSync('git', ['init', '-q', '--bare', bare], { env });
  const seed = join(base, 'seed');
  git(base, 'init', '-q', seed);
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', 'a.txt');
  git(seed, 'commit', '-q', '-m', 'Start');
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'push', '-q', 'origin', 'main', 'main:cb');

  const slot1 = join(base, 'loop-1');
  git(base, 'clone', '-q', bare, slot1);
  git(slot1, 'worktree', 'add', '-q', '--detach', join(base, 'loop-2'), 'origin/cb');
  const slot2 = join(base, 'loop-2');

  // Both slots offer the same candidates in the same order: they end on different cards.
  assert.match(cli(slot1, 1, 'claim', 'K-1', 'K-2').stdout, /claimed K-1/);
  assert.match(cli(slot2, 2, 'claim', 'K-1', 'K-2').stdout, /claimed K-2/, 'the claims dir is shared by the worktrees');
  const refused = cli(slot2, 2, 'claim', 'K-1');
  assert.equal(refused.status, 1);
  // A slot variable that disagrees with the worktree is refused, never trusted: on 2026-10-01 a
  // daemon handed slot 1's environment to slot 2, and both claimed one card.
  const wrong = cli(slot2, 1, 'claim', 'K-3');
  assert.equal(wrong.status, 6);
  assert.match(wrong.stderr, /worktree is slot 2/);
  assert.match(cli(slot1, 1, 'slot').stdout, /RESUME/);
  // A session stopped mid-git-command (a heavy-run pause past its bound) leaves index.lock: RESUME reports it.
  assert.doesNotMatch(cli(slot1, 1, 'slot').stdout, /STALE LOCK/);
  writeFileSync(join(slot1, '.git', 'index.lock'), '');
  assert.match(cli(slot1, 1, 'slot').stdout, /STALE LOCK: .*index.lock/);
  assert.equal(JSON.parse(cli(slot1, 1, 'slot', '--json').stdout).staleIndexLock, true);
  rmSync(join(slot1, '.git', 'index.lock'));

  assert.equal(cli(slot1, 1, 'begin', 'K-1').status, 0);
  assert.equal(git(slot1, 'branch', '--show-current'), 'wt/K-1');
  writeFileSync(join(slot1, 'b.txt'), 'by K-1\n');
  git(slot1, 'add', 'b.txt');
  git(slot1, 'commit', '-q', '-m', 'Add b (K-1)');
  const early = cli(slot1, 1, 'done');
  assert.equal(early.status, 1);
  assert.match(early.stderr, /publish K-1/);
  assert.equal(cli(slot1, 1, 'publish', 'K-1').status, 0);
  const done = cli(slot1, 1, 'done');
  assert.equal(done.status, 0, done.stderr);
  assert.ok(existsSync(join(slot1, '.claude/autoloop.done')));
  assert.equal(git(slot1, 'branch', '--show-current'), '', 'parked detached on the control branch');
  assert.doesNotMatch(cli(slot1, 1, 'claims').stdout, /K-1/);
  assert.doesNotMatch(cli(slot1, 1, 'slot').stdout, /RESUME/);

  // Slot 2 reviews K-1 and integrates it.
  const merged = cli(slot2, 2, 'integrate', 'K-1', 'merge');
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.match(merged.stdout, /merged origin\/wt\/K-1 at [0-9a-f]{7,}/);
  const pushed = cli(slot2, 2, 'integrate', 'K-1', 'push');
  assert.equal(pushed.status, 0, pushed.stdout + pushed.stderr);
  git(seed, 'fetch', '-q', 'origin');
  assert.equal(git(seed, 'show', 'origin/cb:b.txt'), 'by K-1');
});

test('idle is refused on a slot with a card, and parks an empty one', () => {
  const repo = join(base, 'idle', 'loop-1');
  git(base, 'init', '-q', repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'Start');
  assert.match(cli(repo, 1, 'claim', 'K-7').stdout, /claimed K-7/);
  const held = cli(repo, 1, 'idle');
  assert.equal(held.status, 1);
  assert.match(held.stderr, /holds K-7/);
  cli(repo, 1, 'release', 'K-7');
  git(repo, 'switch', '-q', '-c', 'wt/K-7');
  assert.match(cli(repo, 1, 'idle').stderr, /on wt\/K-7/);
  git(repo, 'switch', '-q', '--detach');
  writeFileSync(join(repo, 'a.txt'), 'changed\n');
  assert.match(cli(repo, 1, 'idle').stderr, /Uncommitted changes/);
  git(repo, 'checkout', '-q', '--', 'a.txt');
  assert.ok(!existsSync(join(repo, '.claude/autoloop.idle')), 'nothing is written for a refused call');

  const ok = cli(repo, 1, 'idle', '--reason', 'no card in review');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /parks this slot for 30 min/);
  const marker = JSON.parse(readFileSync(join(repo, '.claude/autoloop.idle'), 'utf8'));
  assert.equal(marker.reason, 'no card in review');
  assert.ok(!existsSync(join(repo, '.claude/autoloop.done')), 'idle is not done');
});

// 2026-11-24: ten sessions in a row were handed a sweep whose checkpoint waited on a sibling's review, claimed nothing,
// raised no wall and ended; each next session got the same unit. `done` and `idle` now answer for the pick, and a
// forced `environment` exit for its wall.
test('done and idle answer for the card the supervisor handed out, and environment only once its wall is raised', () => {
  const repo = join(base, 'pick', 'loop-1');
  git(base, 'init', '-q', repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Start');
  git(repo, 'switch', '-q', '--detach');
  const walled = join(base, 'pick', 'walled');
  const check = join(base, 'pick', 'check.mjs');
  writeFileSync(check, `import { existsSync } from 'node:fs';
const open = !existsSync(${JSON.stringify(walled)});
console.log(JSON.stringify({ open, key: process.env.AUTOLOOP_CARD, reason: open ? 'K-10 is the checkpoint the sweep builds now' : 'only a person' }));
`);
  mkdirSync(join(repo, '.harness', 'config'), { recursive: true });
  writeFileSync(join(repo, '.harness', 'config', 'autoloop.json'),
    JSON.stringify({ doneCheck: { command: `node "${check.replaceAll(String.fromCharCode(92), '/')}"` } }));
  const run = (slot, pick, ...args) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo, env: { ...env, AUTOLOOP_SLOT: String(slot), ...(pick ? { AUTOLOOP_PICK: pick } : {}) }, encoding: 'utf8' });

  for (const args of [['done'], ['done', '--forced', 'environment'], ['idle']]) {
    const refused = run(1, 'K-9', ...args);
    assert.equal(refused.status, 7, `${args.join(' ')}: ${refused.stderr}`);
    assert.match(refused.stderr, /You were handed K-9 and claimed nothing, and it still has work: K-10 is the checkpoint/);
    assert.match(refused.stderr, /cards\.requestHuman/);
  }
  assert.ok(!existsSync(join(repo, '.claude/autoloop.done')) && !existsSync(join(repo, '.claude/autoloop.idle')));

  const slot2 = join(base, 'pick', 'loop-2');
  git(repo, 'worktree', 'add', '-q', '--detach', slot2);
  const other = cli(slot2, 2, 'claim', 'K-9');
  assert.match(other.stdout, /claimed K-9/, other.stderr);
  const idle = run(1, 'K-9', 'idle');
  assert.equal(idle.status, 0, `a pick another slot holds now is not this session's: ${idle.stderr}`);
  rmSync(join(repo, '.claude/autoloop.idle'));
  cli(slot2, 2, 'release', 'K-9');

  assert.match(cli(repo, 1, 'claim', 'K-9').stdout, /claimed K-9/);
  const held = run(1, 'K-9', 'done', '--forced', 'environment');
  assert.equal(held.status, 7, held.stderr);
  assert.match(held.stderr, /K-9 still has work for this session: .*`environment` only once that wall is raised/s);
  writeFileSync(walled, '');
  const done = run(1, 'K-9', 'done', '--forced', 'environment');
  assert.equal(done.status, 0, done.stderr);
  assert.match(readFileSync(join(repo, '.claude/autoloop.done'), 'utf8'), / forced:environment/);
});

// 2026-11-24: fluxor-sync rewrote the tracked .codex/hooks.json in each worktree, every `done` was refused, and each
// session idled until the silence recycle.
test('done and idle pass over a change the harness sync made, and still refuse any other', () => {
  const repo = join(base, 'sync-owned', 'loop-1');
  git(base, 'init', '-q', repo);
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex/hooks.json'), '{"hooks":{}}\n');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Start');
  git(repo, 'switch', '-q', '--detach');
  writeFileSync(join(repo, '.codex/hooks.json'), '{"hooks":{"SessionStart":[]}}\n');

  const idle = cli(repo, 1, 'idle');
  assert.equal(idle.status, 0, idle.stderr);
  rmSync(join(repo, '.claude/autoloop.idle'));
  writeFileSync(join(repo, 'a.txt'), 'changed\n');
  assert.match(cli(repo, 1, 'idle').stderr, /Uncommitted changes/);
  assert.match(cli(repo, 1, 'done').stderr, /Uncommitted changes/);
  git(repo, 'checkout', '-q', '--', 'a.txt');

  const done = cli(repo, 1, 'done');
  assert.equal(done.status, 0, done.stderr);
  assert.ok(existsSync(join(repo, '.claude/autoloop.done')));
  assert.match(git(repo, 'status', '--porcelain'), /\.codex\/hooks\.json/, 'the sync\x27s change is left as it was, never committed');
});

test('status prints the tracker\x27s stop reason and its gate while standing by', () => {
  const repo = join(base, 'status', 'loop-1');
  git(base, 'init', '-q', repo);
  const dir = join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'autoloop');
  mkdirSync(dir, { recursive: true });
  const gate = { branch: 'feat/x', compareUrl: 'https://example.com/compare', wallCard: 'PROJ-9' };
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ slots: [], target: 'cb', source: 't', updatedAt: 0, standby: true, remoteSwitch: { stopReason: 'merge the branch', gate } }));
  const out = cli(repo, 1, 'status').stdout;
  assert.match(out, /^Stopped by the tracker: merge the branch$/m);
  assert.match(out, /^ {2}branch feat\/x · https:\/\/example.com\/compare$/m);
  assert.match(out, /^ {2}merge card PROJ-9$/m);
});

test('start refuses an unknown phase before touching anything', () => {
  const repo = join(base, 'phases');
  git(base, 'init', '-q', repo);
  const r = cli(repo, 0, 'start', '1', '--target', 'cb', '--phases', 'review,doing');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Unknown phase\(s\) doing: use review, ready, todo, refine, or all/);
});

test('start --standby refuses a loop with no remote switch before touching anything', () => {
  const repo = join(base, 'standby');
  git(base, 'init', '-q', repo);
  const r = cli(repo, 0, 'start', '1', '--target', 'cb', '--standby');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--standby needs a remote switch/);
});

test('start refuses to start when pickRun fails on this machine, before touching anything', () => {
  const repo = join(base, 'pickrun');
  git(base, 'init', '-q', repo);
  mkdirSync(join(repo, '.harness', 'config'), { recursive: true });
  writeFileSync(join(repo, '.harness', 'config', 'autoloop.json'),
    JSON.stringify({ pickRun: { command: "echo 'no heartbeat token on this machine' >&2; exit 1" } }));
  const r = cli(repo, 0, 'start', '1', '--target', 'cb');
  assert.equal(r.status, 6);
  assert.match(r.stderr, /pickRun failed on this machine: no heartbeat token on this machine\. Every session would start on an unknown run/);
  assert.equal(existsSync(join(repo, '.git', 'autoloop', 'state.json')), false);
});

test('relaunch carries a known tier into the marker and refuses an unknown one', () => {
  const repo = join(base, 'relaunch-tier', 'loop-1');
  git(base, 'init', '-q', repo);
  const refused = cli(repo, 1, 'relaunch', '--model', 'claude-haiku-5-5', '--effort', 'medium', '--tier', 'admin');
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /read, comment, write/);
  assert.ok(!existsSync(join(repo, '.claude/autoloop.relaunch')), 'nothing is written for a refused tier');

  const ok = cli(repo, 1, 'relaunch', '--model', 'claude-haiku-5-5', '--effort', 'medium', '--tier', 'comment');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(readFileSync(join(repo, '.claude/autoloop.relaunch'), 'utf8')).toolTier, 'comment');
});

test('relaunch for a tool tier alone: refused with tiers off, a marker with tiers on (JAVA-2312)', () => {
  const sameRun = ['--model', 'claude-sonnet-5-5', '--effort', 'high', '--tier', 'comment'];
  const run = (name, tiersOn, runEnv, ...args) => {
    const repo = join(base, name, 'loop-1');
    git(base, 'init', '-q', repo);
    mkdirSync(join(repo, '.harness', 'config'), { recursive: true });
    writeFileSync(join(repo, '.harness', 'config', 'autoloop.json'), JSON.stringify({ tiers: { enabled: tiersOn } }));
    const r = spawnSync(process.execPath, [CLI, 'relaunch', ...args], { cwd: repo, env: { ...env, AUTOLOOP_SLOT: '1', ...runEnv }, encoding: 'utf8' });
    return { r, marker: join(repo, '.claude/autoloop.relaunch') };
  };
  const sonnetHigh = { AUTOLOOP_RUN_MODEL: 'claude-sonnet-5-5', AUTOLOOP_RUN_EFFORT: 'high' };

  const off = run('relaunch-tier-off', false, sonnetHigh, ...sameRun);
  assert.equal(off.r.status, 3, off.r.stderr);
  assert.match(off.r.stderr, /already runs claude-sonnet-5-5\/high.*carry on with your card/s);
  assert.ok(!existsSync(off.marker), 'no marker for a tier-only relaunch');

  const on = run('relaunch-tier-on', true, sonnetHigh, ...sameRun);
  assert.equal(on.r.status, 0, on.r.stderr);
  assert.equal(JSON.parse(readFileSync(on.marker, 'utf8')).toolTier, 'comment');

  const model = run('relaunch-tier-off-model', false, sonnetHigh, '--model', 'claude-haiku-5-5', '--effort', 'medium', '--tier', 'comment');
  assert.equal(model.r.status, 0, model.r.stderr);
  assert.ok(existsSync(model.marker), 'a real model change still relaunches');

  const noEnv = run('relaunch-tier-off-noenv', false, {}, ...sameRun);
  assert.equal(noEnv.r.status, 0, noEnv.r.stderr);
  assert.ok(existsSync(noEnv.marker), 'a session without the run variables behaves as before');
});

test('relaunch onto another role is a relaunch even on the same model and effort; the same role is not (JAVA-2667)', () => {
  const run = (name, runEnv, ...args) => {
    const repo = join(base, name, 'loop-1');
    git(base, 'init', '-q', repo);
    const r = spawnSync(process.execPath, [CLI, 'relaunch', '--model', 'claude-sonnet-5-5', '--effort', 'high', ...args], { cwd: repo, env: { ...env, AUTOLOOP_SLOT: '1', AUTOLOOP_RUN_MODEL: 'claude-sonnet-5-5', AUTOLOOP_RUN_EFFORT: 'high', ...runEnv }, encoding: 'utf8' });
    return { r, marker: join(repo, '.claude/autoloop.relaunch') };
  };
  const other = run('relaunch-role-other', { AUTOLOOP_RUN_ROLE: 'security-reviewer' }, '--role', 'code-reviewer');
  assert.equal(other.r.status, 0, other.r.stderr);
  assert.equal(JSON.parse(readFileSync(other.marker, 'utf8')).role, 'code-reviewer');

  const same = run('relaunch-role-same', { AUTOLOOP_RUN_ROLE: 'code-reviewer' }, '--role', 'code-reviewer');
  assert.equal(same.r.status, 3, same.r.stderr);
  assert.ok(!existsSync(same.marker), 'the same run, role included, is no relaunch');

  const bad = run('relaunch-role-bad', {}, '--role', 'Not A Role');
  assert.equal(bad.r.status, 2);
  assert.ok(!existsSync(bad.marker));
});

test('relaunch refuses a provider the machine does not launch, and writes nothing (JAVA-2227)', () => {
  const repo = join(base, 'relaunch-provider', 'loop-1');
  git(base, 'init', '-q', repo);
  const refused = cli(repo, 1, 'relaunch', '--model', 'gpt-5-codex', '--effort', 'low', '--provider', 'codex');
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /does not launch the provider codex/);
  assert.ok(!existsSync(join(repo, '.claude/autoloop.relaunch')));
  const ok = cli(repo, 1, 'relaunch', '--model', 'claude-haiku-5-5', '--effort', 'medium', '--provider', 'claude-code');
  assert.equal(ok.status, 0, ok.stderr);
});

test('a session held to a tier cannot widen it by relaunching', () => {
  const repo = join(base, 'relaunch-held', 'loop-1');
  git(base, 'init', '-q', repo);
  const held = (...args) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo, env: { ...env, AUTOLOOP_SLOT: '1', AUTOLOOP_TOOL_TIER: 'comment' }, encoding: 'utf8',
  });
  const model = ['--model', 'claude-haiku-5-5', '--effort', 'medium'];
  for (const tierArgs of [['--tier', 'write'], []]) {
    const r = held('relaunch', ...model, ...tierArgs);
    assert.equal(r.status, 2, `held relaunch ${tierArgs.join(' ') || 'with no tier'} is refused`);
    assert.match(r.stderr, /holds the tool tier comment/);
  }
  assert.ok(!existsSync(join(repo, '.claude/autoloop.relaunch')), 'nothing is written for a widening');
  assert.equal(held('relaunch', ...model, '--tier', 'read').status, 0, 'a narrower tier is allowed');
});

test('relaunch writes the marker, keeps the claims, and refuses a bad effort', () => {
  const repo = join(base, 'relaunch', 'loop-1');
  git(base, 'init', '-q', repo);
  assert.match(cli(repo, 1, 'claim', 'K-9').stdout, /claimed K-9/);
  const bad = cli(repo, 1, 'relaunch', '--model', 'claude-sonnet-5-5', '--effort', 'turbo');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /low, medium, high, xhigh, max/);
  assert.equal(cli(repo, 1, 'relaunch', '--effort', 'low').status, 2, 'a model is required');
  assert.ok(!existsSync(join(repo, '.claude/autoloop.relaunch')), 'nothing is written for a refused call');

  const ok = cli(repo, 1, 'relaunch', '--model', 'claude-sonnet-5-5', '--effort', 'medium');
  assert.equal(ok.status, 0, ok.stderr);
  const marker = JSON.parse(readFileSync(join(repo, '.claude/autoloop.relaunch'), 'utf8'));
  assert.equal(marker.model, 'claude-sonnet-5-5');
  assert.equal(marker.effort, 'medium');
  assert.ok(!Number.isNaN(Date.parse(marker.at)));
  assert.ok(!existsSync(join(repo, '.claude/autoloop.done')), 'the done marker is not written');
  assert.match(cli(repo, 1, 'claims').stdout, /K-9/, 'the claim is still held');
});

// a slot handed `<EPIC>@review` claimed the bare epic key, read "taken" as the review being held, and idled.
test('a refused claim of an epic whose review is this session card names the review key', () => {
  const repo = join(base, 'review-hint', 'loop-1');
  git(base, 'init', '-q', repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Start');
  git(repo, 'switch', '-q', '--detach');
  const slot2 = join(base, 'review-hint', 'loop-2');
  git(repo, 'worktree', 'add', '-q', '--detach', slot2);
  assert.match(cli(slot2, 2, 'claim', 'K-1').stdout, /claimed K-1/);
  const session = (pick) => {
    mkdirSync(join(repo, '.git', 'autoloop'), { recursive: true });
    writeFileSync(join(repo, '.git', 'autoloop', 'slot-1.session.json'), JSON.stringify({ pick }));
  };

  const plain = cli(repo, 1, 'claim', 'K-1');
  assert.equal(plain.status, 1);
  assert.doesNotMatch(plain.stdout, /K-1@review/, 'no session file: the message as it was');

  session('Your card is `K-2`: claim it in step 3.');
  assert.doesNotMatch(cli(repo, 1, 'claim', 'K-1').stdout, /K-1@review/, 'a card that is not K-1@review: the message as it was');

  session('Your card is `K-1@review`: claim it in step 3.');
  const refused = cli(repo, 1, 'claim', 'K-1');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /taken: K-1 \(slot 2\)/);
  assert.match(refused.stdout, /card is K-1@review, a unit of its own with its own claim: claim K-1@review/);
  assert.match(cli(repo, 1, 'claim', 'K-1@review').stdout, /claimed K-1@review/);
});

// A card a stopped computer handed off is resumed on another one, which pushes on. When the first
// computer takes the card back, its own copy of the branch is behind: `begin` brings it up to the published tip.
test('begin brings a local card branch that is behind the published one up to it', () => {
  const bare = join(base, 'hand-off', 'remote.git');
  mkdirSync(join(base, 'hand-off'), { recursive: true });
  spawnSync('git', ['init', '-q', '--bare', bare], { env });
  const first = join(base, 'hand-off', 'a', 'loop-1');
  const second = join(base, 'hand-off', 'b', 'loop-1');
  git(base, 'init', '-q', first);
  writeFileSync(join(first, 'a.txt'), 'one\n');
  git(first, 'add', 'a.txt');
  git(first, 'commit', '-q', '-m', 'Start');
  git(first, 'remote', 'add', 'origin', bare);
  git(first, 'push', '-q', 'origin', 'HEAD:cb');
  assert.equal(cli(first, 1, 'begin', 'K-9').status, 0);
  writeFileSync(join(first, 'b.txt'), 'half done\n');
  git(first, 'add', 'b.txt');
  git(first, 'commit', '-q', '-m', 'wip(K-9): handed off at a stop');
  assert.equal(cli(first, 1, 'publish', 'K-9').status, 0);
  git(first, 'switch', '-q', '--detach');

  git(base, 'clone', '-q', bare, second);
  assert.equal(cli(second, 1, 'begin', 'K-9').status, 0);
  writeFileSync(join(second, 'b.txt'), 'finished\n');
  git(second, 'commit', '-q', '-am', 'Finish b (K-9)');
  assert.equal(cli(second, 1, 'publish', 'K-9').status, 0);

  const back = cli(first, 1, 'begin', 'K-9');
  assert.equal(back.status, 0, back.stderr);
  assert.equal(git(first, 'rev-parse', 'HEAD'), git(second, 'rev-parse', 'HEAD'));
  assert.equal(readFileSync(join(first, 'b.txt'), 'utf8'), 'finished\n');
});

// card://JAVA-2648: an unclaimed, detached slot must not mistake harness sync for unfinished work.
function syncWorld(syncOwned) {
  const dir = mkdtempSync(join(base, 'sync-'));
  const repo = join(dir, 'loop-1');
  git(base, 'init', '-q', repo);
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex/hooks.json'), 'base hook\n');
  writeFileSync(join(repo, 'custom.json'), 'base custom\n');
  writeFileSync(join(repo, 'source.txt'), 'original\n');
  writeFileSync(join(repo, 'AGENTS.md'), 'instructions\n');
  symlinkSync('AGENTS.md', join(repo, 'CLAUDE.md'));
  mkdirSync(join(repo, 'nested'));
  writeFileSync(join(repo, 'nested/AGENTS.md'), 'nested instructions\n');
  symlinkSync('AGENTS.md', join(repo, 'nested/CLAUDE.md'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  const bare = join(dir, 'remote.git');
  git(base, 'init', '--bare', '-q', bare);
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main:cb');
  git(repo, 'switch', '-qc', 'wt/K-2648');
  writeFileSync(join(repo, '.codex/hooks.json'), 'destination hook\n');
  writeFileSync(join(repo, 'custom.json'), 'destination custom\n');
  git(repo, 'commit', '-qam', 'destination (K-2648)');
  git(repo, 'push', '-q', 'origin', 'wt/K-2648');
  git(repo, 'switch', '-q', '--detach', 'origin/cb');
  if (syncOwned) {
    mkdirSync(join(repo, '.harness/config'), { recursive: true });
    writeFileSync(join(repo, '.harness/config/autoloop.json'), JSON.stringify({ syncOwned }));
  }
  return repo;
}

for (const path of ['.codex/hooks.json', 'custom.json']) {
  test(`begin and slot ignore the configured rewrite of ${path} on a detached slot`, () => {
    const repo = syncWorld(path === 'custom.json' ? [path] : undefined);
    const state = () => JSON.parse(cli(repo, 1, 'slot', '--json').stdout);
    assert.equal(state().resume, false);
    writeFileSync(join(repo, path), 'machine rewrite\n');
    assert.equal(state().dirty, false);
    assert.equal(state().resume, false);
    const result = cli(repo, 1, 'begin', 'K-2648');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(repo, 'branch', '--show-current'), 'wt/K-2648');
    assert.equal(readFileSync(join(repo, path), 'utf8'), path === 'custom.json' ? 'destination custom\n' : 'destination hook\n');
    assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(state().resume, true, 'a card branch still resumes');
  });
}

for (const change of ['source', 'mixed', 'staged source', 'staged hook', 'edited pointer', 'staged pointer', 'unconfigured hook']) {
  test(`begin protects ${change} and leaves the branch, index and worktree intact`, () => {
    const repo = syncWorld(change === 'unconfigured hook' ? [] : undefined);
    if (['mixed', 'staged hook', 'unconfigured hook'].includes(change)) writeFileSync(join(repo, '.codex/hooks.json'), 'rewrite\n');
    if (['source', 'mixed', 'staged source'].includes(change)) writeFileSync(join(repo, 'source.txt'), 'edited\n');
    if (change.includes('pointer')) {
      rmSync(join(repo, 'CLAUDE.md'));
      writeFileSync(join(repo, 'CLAUDE.md'), change === 'staged pointer' ? 'AGENTS.md' : 'different target');
    }
    if (change.startsWith('staged')) git(repo, 'add', '.');
    const before = git(repo, 'diff', 'HEAD', '--binary');
    const index = git(repo, 'diff', '--cached', '--binary');
    const state = JSON.parse(cli(repo, 1, 'slot', '--json').stdout);
    assert.equal(state.dirty, true);
    assert.equal(state.resume, true);
    const result = cli(repo, 1, 'begin', 'K-2648');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Uncommitted changes/);
    assert.equal(git(repo, 'branch', '--show-current'), '');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/cb'));
    assert.equal(git(repo, 'diff', 'HEAD', '--binary'), before);
    assert.equal(git(repo, 'diff', '--cached', '--binary'), index);
  });
}

test('equivalent unstaged pointer is machine state, but claims still resume', () => {
  const repo = syncWorld();
  rmSync(join(repo, 'CLAUDE.md'));
  writeFileSync(join(repo, 'CLAUDE.md'), 'AGENTS.md');
  const state = () => JSON.parse(cli(repo, 1, 'slot', '--json').stdout);
  assert.equal(state().dirty, false);
  assert.equal(state().resume, false);
  assert.equal(cli(repo, 1, 'claim', 'K-2648').status, 0);
  assert.equal(state().resume, true);
  assert.equal(cli(repo, 1, 'begin', 'K-2648').status, 0);
  assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
});

for (const path of ['.codex/hooks.json', 'custom.json', 'CLAUDE.md', 'nested/CLAUDE.md']) {
  for (const configured of path.endsWith('CLAUDE.md') ? [false, true] : [false]) {
    test(`review merge, push and abort accept machine-only ${path}, configured=${configured}`, () => {
      const repo = syncWorld(configured ? ['.codex/hooks.json', path] : path === 'custom.json' ? [path] : undefined);
      const rewrite = () => {
        if (path.endsWith('CLAUDE.md')) rmSync(join(repo, path));
        writeFileSync(join(repo, path), path.endsWith('CLAUDE.md') ? 'AGENTS.md' : 'machine rewrite\n');
        if (path.endsWith('CLAUDE.md')) writeFileSync(join(repo, '.codex/hooks.json'), 'machine rewrite\n');
      };
      rewrite();
      let result = cli(repo, 1, 'integrate', 'K-2648', 'merge');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(repo, 'branch', '--show-current'), '');
      assert.equal(readFileSync(join(repo, '.codex/hooks.json'), 'utf8'), 'destination hook\n');
      rewrite();
      result = cli(repo, 1, 'integrate', 'K-2648', 'push');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'ls-remote', 'origin', 'refs/heads/cb').split(/\s/)[0]);
      rewrite();
      result = cli(repo, 1, 'integrate', 'K-2648', 'abort');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
    });
  }
}

for (const step of ['merge', 'push', 'abort']) {
  test(`review ${step} preserves a genuine pointer edit alongside the synced hook`, () => {
    const repo = syncWorld();
    writeFileSync(join(repo, '.codex/hooks.json'), 'rewrite\n');
    rmSync(join(repo, 'CLAUDE.md'));
    writeFileSync(join(repo, 'CLAUDE.md'), 'real change');
    const before = git(repo, 'diff', 'HEAD', '--binary');
    const result = cli(repo, 1, 'integrate', 'K-2648', step);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(git(repo, 'diff', 'HEAD', '--binary'), before);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/cb'));
  });
}

test('mixed staged and unstaged work is preserved before any machine cleanup', () => {
  const repo = syncWorld();
  writeFileSync(join(repo, 'source.txt'), 'staged\n');
  git(repo, 'add', 'source.txt');
  writeFileSync(join(repo, 'source.txt'), 'unstaged\n');
  writeFileSync(join(repo, '.codex/hooks.json'), 'rewrite\n');
  const result = cli(repo, 1, 'begin', 'K-2648');
  assert.equal(result.status, 1);
  assert.equal(git(repo, 'show', ':source.txt'), 'staged');
  assert.equal(readFileSync(join(repo, 'source.txt'), 'utf8'), 'unstaged\n');
  assert.equal(readFileSync(join(repo, '.codex/hooks.json'), 'utf8'), 'rewrite\n');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/cb'));
});

test('a configured pointer still protects a genuinely changed symlink target', () => {
  const repo = syncWorld(['CLAUDE.md']);
  rmSync(join(repo, 'CLAUDE.md'));
  symlinkSync('source.txt', join(repo, 'CLAUDE.md'));
  const before = git(repo, 'diff', '--binary');
  assert.equal(cli(repo, 1, 'begin', 'K-2648').status, 1);
  assert.equal(git(repo, 'diff', '--binary'), before);
});

// card://JAVA-2648: pointer identity applies at every depth, including configured sync paths.
for (const path of ['CLAUDE.md', 'nested/CLAUDE.md']) {
  for (const configured of [false, true]) {
    test(`slot and begin accept equivalent ${path}, configured=${configured}`, () => {
      const repo = syncWorld(configured ? ['.codex/hooks.json', path] : undefined);
      for (const pointer of ['CLAUDE.md', 'nested/CLAUDE.md']) {
        rmSync(join(repo, pointer));
        writeFileSync(join(repo, pointer), 'AGENTS.md');
      }
      writeFileSync(join(repo, '.codex/hooks.json'), 'rewrite\n');
      const state = JSON.parse(cli(repo, 1, 'slot', '--json').stdout);
      assert.equal(state.dirty, false);
      assert.equal(state.resume, false);
      const result = cli(repo, 1, 'begin', 'K-2648');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(repo, 'branch', '--show-current'), 'wt/K-2648');
      assert.equal(readFileSync(join(repo, '.codex/hooks.json'), 'utf8'), 'destination hook\n');
      assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
    });
  }
  for (const change of ['target', 'text', 'staged equivalent', 'staged target']) {
    for (const command of [['begin', 'K-2648'], ...['merge', 'push', 'abort'].map(step => ['integrate', 'K-2648', step])]) {
      test(`${command.join(' ')} preserves configured ${path}: ${change}`, () => {
        const repo = syncWorld(['.codex/hooks.json', path]);
        rmSync(join(repo, path));
        if (change.includes('target')) symlinkSync('different-target.md', join(repo, path));
        else writeFileSync(join(repo, path), change === 'text' ? 'real edit' : 'AGENTS.md');
        if (change.startsWith('staged')) git(repo, 'add', path);
        writeFileSync(join(repo, '.codex/hooks.json'), 'rewrite\n');
        const before = git(repo, 'diff', 'HEAD', '--binary');
        const index = git(repo, 'diff', '--cached', '--binary');
        const state = JSON.parse(cli(repo, 1, 'slot', '--json').stdout);
        assert.equal(state.dirty, true);
        assert.equal(state.resume, true);
        const result = cli(repo, 1, ...command);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(git(repo, 'branch', '--show-current'), '');
        assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/cb'));
        assert.equal(git(repo, 'diff', 'HEAD', '--binary'), before);
        assert.equal(git(repo, 'diff', '--cached', '--binary'), index);
      });
    }
  }
}

test('an incomplete or repeated card filter never starts an unrestricted loop', () => {
  const repo = join(base, 'incomplete-filter');
  git(base, 'init', '-q', repo);
  for (const args of [['--cards'], ['--cards', ''], ['--cards', '--quiet'], ['--cards=PX-1'], ['--cards', 'PX-1', '--cards', 'PX-2']]) {
    const result = cli(repo, 0, 'start', '1', '--target', 'cb', '--standby', ...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--cards/);
  }
});
