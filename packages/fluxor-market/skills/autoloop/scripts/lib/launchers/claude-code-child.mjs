// The child half of the Claude Code launcher: a slot's session is a detached `claude -p` process this
// launcher owns, not a `--bg` session in Claude Code's daemon. A `--bg` session puts its job id in the
// system prompt, so the cache reads only up to that line and rewrites the rest at every start; a `-p`
// session keeps the whole start context readable from the cache.
//
// The supervisor reads sessions as `{id, name, cwd, status, startedAt, sessionId}`. A child's entry is
// built from `slot-N.child.json`: `busy` while its pid lives and its transcript shows up, `idle` once it
// exits (a `-p` session exits when its turn ends, which is what `--bg` reports as idle).
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { withWslenv } from '../context.mjs';

/** A pid with no transcript this long after the start is taken as gone (the pid may belong to another process now). */
export const TRANSCRIPT_GRACE_MS = 60_000;

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** Kills the process tree of `pid`. */
export function killTree(pid, { platform = process.platform, kill = process.kill, run = spawn } = {}) {
  try {
    if (platform === 'win32') run('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else kill(-pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}

/** The settings a child starts with: the slot's variables, and no git snapshot in the system prompt (it changes with every merge). */
export const childSettings = (env, names, wslenv) => ({
  env: { ...env, WSLENV: withWslenv({ WSLENV: wslenv ?? '' }, names).WSLENV },
  includeGitInstructions: false,
  ...(env.AUTOLOOP_CLIENT === 'claude' && env.AUTOLOOP_CONTEXT_DIR ? {
    hooks: { PostToolUse: [{ matcher: '^mcp__officium__(discover|query)$', hooks: [
      { type: 'command', command: 'node .harness/skills/autoloop/scripts/context-result.mjs', timeout: 5 },
    ] }] },
  } : {}),
});

/**
 * The cache flags this CLI knows, read once from its `--help`: an older CLI refuses a flag it does not know. A newer
 * help folds the file variant into its flag as `--append-system-prompt[-file]` (Claude Code 2.1.331): missed, the
 * whole prompt went into argv and every launch failed on Windows' command-line limit (spawn ENAMETOOLONG).
 */
export function cacheFlags(helpText) {
  const text = String(helpText ?? '');
  return { systemFile: /--append-system-prompt(-file|\[-file\])/.test(text), excludeDynamic: text.includes('--exclude-dynamic-system-prompt-sections') };
}

/**
 * The child-process half of a launcher, provider-neutral: `prepare` says how the CLI is started, `{args, stdin, stdout?, extra?}`
 * (`stdin` is written to the child, `stdout` is a file its output goes to instead of the launch log, `extra` is kept in
 * `slot-N.child.json`). A child's exit code is kept in its pid file when it exits, and `killed` when `stop` ended it,
 * which is what `result` reports. Without `prepare` the child is `claude -p`.
 *
 * Every provider's children share the state dir, so each entry names its `provider` and `list` returns only this
 * launcher's own, because read by Claude's rule a Codex child has no transcript and reads idle while it works. An entry
 * that names no provider is Claude Code's, as a run with no provider is. `stop`, `remove` and `result` find a child by
 * id whatever its provider, so a slot that moves to another provider still clears the session it leaves.
 */
export function createChild(ctx, { command, provider = 'claude-code', transcriptMtime, prepare, isAlive = alive, kill = killTree, help = () => spawnSync(command, ['--help'], { encoding: 'utf8', windowsHide: true }).stdout }) {
  const file = (n) => ctx.fs(`${ctx.stateDir}/slot-${n}.child.json`);
  let flags = null;
  /** A string prompt is passed as it was; blocks put their system part in a file the CLI appends, when it can. */
  const cacheArgs = (prompt, n) => {
    if (typeof prompt === 'string') return { args: [], user: prompt };
    flags ??= cacheFlags(help());
    if (!flags.systemFile) return { args: [], user: `${prompt.system}\n${prompt.user}` };
    const system = ctx.fs(`${ctx.stateDir}/slot-${n}.system.md`);
    writeFileSync(system, prompt.system);
    return { args: ['--append-system-prompt-file', system, ...(flags.excludeDynamic ? ['--exclude-dynamic-system-prompt-sections'] : [])], user: prompt.user };
  };
  /** How `claude -p` is started: its settings file, then the prompt's blocks in cache order. The stable part is an appended
   * system prompt the CLI caches with its own, and the per-machine sections leave the system prompt, so every session of
   * the slot reads the same prefix. The user part goes in on stdin, never in argv: a card's unit block (a send-back's
   * findings and diff) is unbounded, and Windows refuses a command line over 32,767 characters before the CLI starts. */
  const claudePrepare = ({ launchPlan, slot, prompt, sessionId }) => {
    const settings = ctx.fs(`${ctx.stateDir}/slot-${slot.n}.settings.json`);
    writeFileSync(settings, `${JSON.stringify(childSettings(launchPlan.env, Object.keys(launchPlan.env), process.env.WSLENV), null, 2)}\n`);
    const blocks = cacheArgs(prompt, slot.n);
    return { args: ['-p', ...launchPlan.args, ...blocks.args, '--settings', settings, '--session-id', sessionId, '-n', `loop-${slot.n}`], stdin: blocks.user };
  };
  const read = (path) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return null;
    }
  };
  const entries = () => {
    if (!existsSync(ctx.fs(ctx.stateDir))) return [];
    return readdirSync(ctx.fs(ctx.stateDir))
      .filter((f) => /^slot-\d+\.child\.json$/.test(f))
      .map((f) => read(ctx.fs(`${ctx.stateDir}/${f}`)))
      .filter(Boolean);
  };
  const slotOf = (c) => c.name.replace('loop-', '');
  const patch = (c, fields) => writeFileSync(file(slotOf(c)), `${JSON.stringify({ ...c, ...fields })}\n`);
  const live = (c) => isAlive(c.pid) && (transcriptMtime(c) !== null || Date.now() - c.startedAt < TRANSCRIPT_GRACE_MS);
  return {
    list() {
      return entries()
        .filter((c) => (c.provider ?? 'claude-code') === provider)
        .map((c) => ({ id: c.id, name: c.name, cwd: c.cwd, kind: 'background', status: live(c) ? 'busy' : 'idle', startedAt: c.startedAt, sessionId: c.sessionId }));
    },
    async launch(launchPlan, slot, prompt) {
      mkdirSync(ctx.fs(ctx.stateDir), { recursive: true });
      const cwd = ctx.fs(slot.worktree);
      const sessionId = randomUUID();
      const names = Object.keys(launchPlan.env);
      const { args, stdin = '', stdout, extra = {} } = (prepare ?? claudePrepare)({ launchPlan, slot, prompt, cwd, sessionId, runId: sessionId.slice(0, 8) });
      const out = ctx.fs(`${ctx.stateDir}/launch-${slot.n}.log`);
      const fd = openSync(out, 'w');
      const outFd = stdout ? openSync(stdout, 'w') : fd;
      let child;
      try {
        child = spawn(command, args, { cwd, env: withWslenv({ ...process.env, ...launchPlan.env }, names), detached: true, stdio: ['pipe', outFd, fd], windowsHide: true });
      } catch (e) {
        // A synchronous spawn failure is this launch's failed start, not a poll that fails the same way forever.
        closeSync(fd);
        if (outFd !== fd) closeSync(outFd);
        return { error: String(e).slice(0, 500) };
      }
      let failed = null;
      child.on('error', (e) => (failed = String(e)));
      let exited = null; // an exit before the pid file exists is written into it below
      child.on('exit', (code) => {
        exited = code ?? 1;
        const c = read(file(slot.n));
        if (c?.pid === child.pid) patch(c, { exitCode: exited });
      });
      child.stdin.on('error', () => {}); // a CLI that exits before reading is the launch's failure, reported below
      child.stdin.end(stdin);
      child.unref();
      closeSync(fd);
      if (outFd !== fd) closeSync(outFd);
      await new Promise((r) => setTimeout(r, 1000));
      if (failed || !child.pid) return { error: (failed ?? `no pid; see ${out}`).slice(0, 500) };
      const id = `c-${child.pid}`;
      const entry = { id, pid: child.pid, sessionId, name: `loop-${slot.n}`, cwd, startedAt: Date.now(), provider, ...extra, ...(exited === null ? {} : { exitCode: exited }) };
      writeFileSync(file(slot.n), `${JSON.stringify(entry)}\n`);
      return { id };
    },
    stop(id) {
      const c = entries().find((e) => e.id === id);
      if (!c) return;
      patch(c, { killed: true });
      kill(c.pid);
    },
    remove(id) {
      for (const c of entries().filter((e) => e.id === id)) rmSync(file(slotOf(c)), { force: true });
    },
    /** What the final-reply poster reads once the run ended, or null while its process lives. */
    result(id) {
      const c = entries().find((e) => e.id === id);
      if (!c || isAlive(c.pid)) return null;
      return { replyFile: c.replyFile ?? null, streamFile: c.streamFile ?? null, exitCode: c.exitCode ?? null, killed: c.killed === true };
    },
  };
}
