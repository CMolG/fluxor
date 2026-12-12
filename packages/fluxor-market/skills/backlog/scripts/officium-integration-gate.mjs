#!/usr/bin/env node
/**
 * The pre-review integration gate (card://JAVA-2605): before a card reaches Review, its checkpoint commit is merged
 * with the freshly fetched control branch, and the merged tree must build and pass the project's checks. 40 of 138
 * send-backs (Nov 16-22) were `integration-failed`, found by a reviewer after a whole review session; this finds them
 * in the author's own session, which keeps the card and spends no rework.
 *
 * Run by the `officium-integration-gate` preTool hook on both paths into Review, `cards.move {status: review}` and
 * `cards.setCheckpoint {state: completed}`, with the hook payload on stdin:
 *   1. `git fetch <remote> <control>`; the merge is `git merge-tree --write-tree HEAD <remote>/<control>`, in git's
 *      object store, so no worktree is touched and the merged tree hash is exact.
 *   2. A conflict denies the call with the conflicting files.
 *   3. With `checks` configured, a temporary worktree is checked out at the merged commit, `prepare` runs, then
 *      each check (`{base}` is `<remote>/<control>`); the first red denies with its tail. The worktree is always
 *      removed.
 *   4. Green: the attestation {head, control, controlSha, tree, checks, at} is written under the repository's git
 *      dir, so integration can tell whether the control branch moved since (`verify`).
 * Exit 2 denies (stderr reaches the agent), anything else lets the call through. It fails open when it cannot
 * gate (no control branch named, no git, a fetch that fails): a guardrail that breaks must not block the board.
 *
 * Config: `<harness>/config/integration-gate.json` {controlBranch?, remote?, checks?: string[], prepare?: string,
 * timeoutSeconds?}; the control branch is AUTOLOOP_TARGET when a loop runs it, else `controlBranch`.
 */
import { isMainModule } from './cli-entry.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEY = /^[A-Z][A-Z0-9]*-\d+$/;

/**
 * Whether a tool call is a move into Review, and the card key it names when it names one. Two shapes reach each
 * operation: the dispatcher's `query {operation, params}` and a per-operation tool (`mcp__<server>__cards_move`).
 */
export function gatedCall(payload, server = 'officium') {
  const tool = String(payload?.tool_name ?? '');
  const input = payload?.tool_input ?? {};
  let operation;
  let params;
  if (tool === `mcp__${server}__query`) {
    operation = input.operation;
    params = input.params ?? {};
  } else if (tool.startsWith(`mcp__${server}__cards_`)) {
    operation = `cards.${tool.slice(`mcp__${server}__cards_`.length)}`;
    params = input;
  } else {
    return null;
  }
  const toReview = (operation === 'cards.move' && params.status === 'review')
    || (operation === 'cards.setCheckpoint' && params.state === 'completed');
  if (!toReview) return null;
  const key = [params.cardKey, params.key, params.cardId, params.keyOrId].find((v) => typeof v === 'string' && KEY.test(v)) ?? null;
  return { operation, key };
}

/** The files `git merge-tree --name-only` lists after the tree hash, when the merge conflicts. */
export function conflictedFiles(stdout) {
  const lines = String(stdout ?? '').split('\n').map((l) => l.trim());
  const files = [];
  for (const line of lines.slice(1)) {
    if (!line) break; // the informational messages follow an empty line
    files.push(line);
  }
  return [...new Set(files)];
}

const tail = (text, lines = 40) => String(text ?? '').trimEnd().split('\n').slice(-lines).join('\n');

/**
 * Runs the gate. `git(args, opts)` and `sh(command, cwd)` answer {status, stdout, stderr}; injected by the tests.
 * Returns {verdict: 'pass' | 'deny' | 'skip', message, attestation?}.
 */
export function runGate({ root, control, remote = 'origin', checks = [], prepare = null, git, sh, scratch = () => mkdtempSync(join(tmpdir(), 'gate-')), now = () => new Date() }) {
  if (!control) return { verdict: 'skip', message: 'no control branch named: the integration gate does not run' };
  const head = git(['rev-parse', 'HEAD'], { cwd: root });
  if (head.status !== 0) return { verdict: 'skip', message: 'not a git repository' };
  const headSha = head.stdout.trim();
  if (git(['fetch', '-q', remote, control], { cwd: root }).status !== 0) {
    return { verdict: 'skip', message: `git fetch ${remote} ${control} failed: the integration gate does not run` };
  }
  const controlSha = git(['rev-parse', `${remote}/${control}`], { cwd: root }).stdout.trim();
  const merged = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', headSha, controlSha], { cwd: root });
  if (merged.status === 1) {
    const files = conflictedFiles(merged.stdout);
    return {
      verdict: 'deny',
      message: `merging ${remote}/${control} (${controlSha.slice(0, 9)}) into this checkpoint (${headSha.slice(0, 9)}) conflicts in:\n`
        + files.map((f) => `  ${f}`).join('\n')
        + `\nMerge ${remote}/${control} into your branch (merge, never rebase), resolve keeping both sides' intent, commit, and move the card again.`,
    };
  }
  if (merged.status !== 0) return { verdict: 'skip', message: `git merge-tree failed: ${tail(merged.stderr, 5)}` };
  const tree = merged.stdout.split('\n')[0].trim();
  const ran = [];
  if (checks.length > 0) {
    const commit = git(['commit-tree', tree, '-p', headSha, '-p', controlSha, '-m', 'integration gate'], { cwd: root }).stdout.trim();
    const dir = scratch();
    try {
      if (git(['worktree', 'add', '-q', '--detach', dir, commit], { cwd: root }).status !== 0) {
        return { verdict: 'skip', message: 'could not check the merged tree out' };
      }
      const base = `${remote}/${control}`;
      for (const command of [prepare, ...checks].filter(Boolean)) {
        const line = command.replaceAll('{base}', base);
        const r = sh(line, dir);
        ran.push(line);
        if (r.status !== 0) {
          return {
            verdict: 'deny',
            message: `the checkpoint merged with ${base} (tree ${tree.slice(0, 12)}) fails \`${line}\`:\n${tail(`${r.stdout ?? ''}\n${r.stderr ?? ''}`)}\nFix it on your branch (merging ${base} first if the break comes from there), commit, and move the card again.`,
          };
        }
      }
    } finally {
      git(['worktree', 'remove', '--force', dir], { cwd: root });
    }
  }
  return {
    verdict: 'pass',
    message: `integration gate: ${headSha.slice(0, 9)} merges cleanly with ${remote}/${control} (${controlSha.slice(0, 9)})${ran.length ? ` and passes ${ran.length} check(s)` : ''}`,
    attestation: { head: headSha, control: `${remote}/${control}`, controlSha, tree, checks: ran, at: now().toISOString() },
  };
}

/**
 * Whether an attestation still holds: the control branch has not moved and the merge gives the same tree. A false
 * answer means the gate must run again before the card is integrated.
 */
export function attestationHolds(attestation, { root, git }) {
  if (!attestation?.head || !attestation?.controlSha) return false;
  const controlSha = git(['rev-parse', attestation.control], { cwd: root }).stdout.trim();
  if (controlSha !== attestation.controlSha) return false;
  const merged = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', attestation.head, controlSha], { cwd: root });
  return merged.status === 0 && merged.stdout.split('\n')[0].trim() === attestation.tree;
}

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error) : '') };
};

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function attestationPath(root, head) {
  const gitDir = run('git', ['rev-parse', '--git-common-dir'], { cwd: root }).stdout.trim();
  const dir = join(gitDir.startsWith('/') || /^[A-Za-z]:/.test(gitDir) ? gitDir : join(root, gitDir), 'officium-integration-gate');
  return { dir, file: join(dir, `${head}.json`) };
}

export function main(env = process.env, stdin = '') {
  let payload = {};
  try {
    payload = JSON.parse(stdin || '{}');
  } catch {
    return 0;
  }
  const root = env.CLAUDE_PROJECT_DIR || run('git', ['rev-parse', '--show-toplevel'], { cwd: payload.cwd || '.' }).stdout.trim();
  if (!root || !existsSync(root)) return 0;
  const harness = join(root, env.HARNESS_DIR || '.harness');
  const server = readJson(join(harness, 'config/backlog.json'))?.mcpServer ?? 'officium';
  if (!gatedCall(payload, server)) return 0;
  const config = readJson(join(harness, 'config/integration-gate.json')) ?? {};
  const timeout = (config.timeoutSeconds ?? 540) * 1000;
  const result = runGate({
    root,
    control: env.AUTOLOOP_TARGET || config.controlBranch || null,
    remote: config.remote ?? 'origin',
    checks: Array.isArray(config.checks) ? config.checks : [],
    prepare: typeof config.prepare === 'string' ? config.prepare : null,
    git: (args, opts) => run('git', args, { timeout, ...opts }),
    sh: (command, cwd) => run('bash', ['-c', command], { cwd, timeout }),
  });
  if (result.verdict === 'deny') {
    process.stderr.write(`officium-integration-gate: the card does not go to review yet.\n${result.message}\n`);
    return 2;
  }
  if (result.attestation) {
    const { dir, file } = attestationPath(root, result.attestation.head);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(result.attestation, null, 2)}\n`);
    } catch {
      // An attestation that cannot be written only means integration re-runs the gate.
    }
  }
  return 0;
}

if (isMainModule(import.meta)) {
  let code = 0;
  try {
    code = main(process.env, readFileSync(0, 'utf8'));
  } catch {
    code = 0;
  }
  process.exit(code);
}
