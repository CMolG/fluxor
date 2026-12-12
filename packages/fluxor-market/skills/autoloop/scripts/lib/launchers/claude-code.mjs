// The Claude Code launcher: every verb and flag the loop speaks to `claude` lives here. The
// supervisor and the tool tiers reach the agent CLI only through a launcher, so a second provider is a
// second file beside this one, not a branch inside them.
//
// A launcher is { provider, tierArgs, plan, launch, list, stop, remove, activity }. By default a slot's
// session is a child process (`claude -p`, see claude-code-child.mjs), so its start context is read from the
// cache; with `claude.background: true` it is a background session (`claude --bg`), listed by `claude agents --json`.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { withWslenv } from '../context.mjs';
import { createChild } from './claude-code-child.mjs';
import { promptText } from '../launch-prompt.mjs';
import { pendingTasks } from '../turn-state.mjs';

export const PROVIDER = 'claude-code';

/** The file-writing tools a session below `write` does not get. */
export const DENIED_BELOW_WRITE = ['Edit', 'Write', 'NotebookEdit', 'PowerShell'];

/** The flags that hold a session to a tier below `write`. */
export const tierArgs = (_tier, deniedTools = []) => ['--disallowedTools', [...DENIED_BELOW_WRITE, ...deniedTools].join(' ')];

/** The directory name Claude Code keeps a cwd's transcripts under. */
export const projectDirName = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

const sameCwd = (a, b) => (a ?? '').replace(/\//g, '\\').toLowerCase() === (b ?? '').replace(/\//g, '\\').toLowerCase();

/**
 * The background sessions in `claude agents --json` output, or null when it is no session list,
 * which makes the poll an unknown one. A notice printed before the list (an update available) is
 * skipped: unparsed, one ended the supervisor.
 */
export function parseAgents(stdout) {
  const text = stdout?.trim() || '[]';
  const start = text.search(/^\s*\[/m);
  try {
    const all = JSON.parse(start < 0 ? text : text.slice(start));
    return Array.isArray(all) ? all.filter((a) => a?.kind === 'background') : null;
  } catch {
    return null;
  }
}

/**
 * What a launch of `slot` starts `claude` with: the configured arguments, the run's model and effort,
 * the tier's tools held back (`held`, from `toolSurface`), and the environment with the tier in it. A run
 * with no tier launches as before.
 */
export function plan(ctx, slot, env, held) {
  const run = slot.run ? ['--model', slot.run.model, '--effort', slot.run.effort] : [];
  return { args: [...ctx.config.claude.args, ...run, ...held.args], env: { ...env, ...held.env } };
}

export function create(ctx) {
  const { command } = ctx.config.claude;
  const claude = (args, opts = {}) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...opts });
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  /** When the session's transcript last changed (ms), or null: any message or tool result writes to it. */
  const pathOf = (worktree, sessionId) => join(configDir, 'projects', projectDirName(ctx.fs(worktree)), `${sessionId}.jsonl`);
  const activity = (slot, session) => {
    try {
      return statSync(pathOf(slot.worktree, session.sessionId)).mtimeMs;
    } catch {
      return null;
    }
  };
  /** How many background tasks the session's transcript shows still running (turn-state.mjs); null when unread. */
  const pending = (slot, session) => {
    try {
      return pendingTasks(readFileSync(pathOf(slot.worktree, session.sessionId), 'utf8')).length;
    } catch {
      return null;
    }
  };
  /** The transcript the slot's last session wrote, for a usage report it never sent; null when it left none. */
  const transcript = (slot) => {
    if (!slot?.sessionId) return null;
    const path = pathOf(slot.worktree, slot.sessionId);
    try {
      statSync(path);
      return path;
    } catch {
      return null;
    }
  };
  if (ctx.config.claude.background !== true) {
    return { provider: PROVIDER, tierArgs, plan, ...createChild(ctx, { command, transcriptMtime: (c) => activity({ worktree: c.cwd }, c) }), activity, pending, transcript };
  }
  const launcher = {
    provider: PROVIDER,
    tierArgs,
    plan,
    transcript,
    list() {
      const r = claude(['agents', '--json']);
      if (r.status !== 0) return null; // unknown this poll: decide nothing from it
      return parseAgents(r.stdout);
    },
    async launch(launchPlan, slot, prompt) {
      const cwd = ctx.fs(slot.worktree);
      const name = `loop-${slot.n}`;
      const out = ctx.fs(`${ctx.stateDir}/launch-${slot.n}.log`);
      const fd = openSync(out, 'w');
      // The slot's variables go in a per-session settings file, not in this process's environment:
      // every `--bg` session is hosted by Claude Code's background daemon and inherits ITS
      // environment, which is whichever launch started the daemon. On 2026-10-01 both slots ran as
      // slot 1 that way. Settings `env` is applied by the session itself.
      const settings = ctx.fs(`${ctx.stateDir}/slot-${slot.n}.settings.json`);
      const names = Object.keys(launchPlan.env);
      writeFileSync(settings, `${JSON.stringify({ env: { ...launchPlan.env, WSLENV: withWslenv({ WSLENV: process.env.WSLENV ?? '' }, names).WSLENV } }, null, 2)}\n`);
      const since = Date.now();
      // Never waited on: the session lives in Claude Code's background service, and the `claude --bg`
      // that started it was seen still alive after printing its id (2026-10-01), so its exit says
      // nothing about the session and a poll must not hang on it. The id is what is waited for.
      const child = spawn(command, [...launchPlan.args, '--settings', settings, '--bg', '-n', name, promptText(prompt)], {
        cwd,
        env: withWslenv({ ...process.env, ...launchPlan.env }, names),
        detached: true,
        stdio: ['ignore', fd, fd],
        windowsHide: true,
      });
      let failed = null;
      child.on('error', (e) => (failed = String(e)));
      child.unref();
      closeSync(fd);
      for (let waited = 0; waited < 60_000; waited += 1000) {
        await new Promise((r) => setTimeout(r, 1000));
        const text = readFileSync(out, 'utf8');
        const id = /backgrounded\s*·\s*([0-9a-f]{6,})/.exec(text)?.[1];
        if (id) return { id };
        const found = (launcher.list() ?? []).find((a) => a.name === name && sameCwd(a.cwd, cwd) && a.startedAt >= since - 5000);
        if (found) return { id: found.id };
        if (failed || (child.exitCode !== null && child.exitCode !== 0)) return { error: (failed ?? text.trim()).slice(0, 500) || `exit ${child.exitCode}` };
      }
      return { error: `no session named ${name} appeared within 60 s; see ${out}` };
    },
    stop: (id) => claude(['stop', id]),
    remove: (id) => claude(['rm', id]),
    activity,
    pending,
  };
  return launcher;
}
