// The Codex launcher, and `local` (a local model through the same CLI). A slot's session is a detached
// `codex exec` child that exits when its turn ends, so the child model of claude-code-child.mjs applies as is:
// busy while the process lives, idle after, and the done markers are plain files any provider writes.
//
// Codex has no tool tiers: its hooks fail open on a native Windows install (`.codex/hooks.json`), so a tier
// below `write` could not be held. A run below `write` is a failed start naming why, never a launch without the hold.
// The stream (`--json`) goes to `slot-N.codex.<runId>.jsonl` in the state dir and the final reply (`-o`) to
// `slot-N.reply.<runId>.txt` under the OS temp dir: `codex -o` refuses a UNC path ("contains a reparse point"), and on
// Windows the state dir of a WSL tree is one. For `local`, whose model cannot post to the tracker, the
// supervisor's final-reply poster reads both through `result`.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChild } from './claude-code-child.mjs';

export const PROVIDER = 'codex';
export const LOCAL = 'local';

/** The reasoning efforts `codex exec` takes (`model_reasoning_effort`). */
export const EFFORTS = ['low', 'medium', 'high'];

/** Whether launcher-owned args already set a Codex config key (including either -c spelling). */
function hasConfigOverride(args, key) {
  return args.some((arg, index) => {
    if (typeof arg !== 'string') return false;
    if (arg === '-c' || arg === '--config') return String(args[index + 1] ?? '').split('=', 1)[0] === key;
    const inline = arg.startsWith('--config=') ? arg.slice('--config='.length)
      : arg.startsWith('-c=') ? arg.slice(3)
        : arg.startsWith('-c') && arg.length > 2 ? arg.slice(2)
          : arg;
    return inline.split('=', 1)[0] === key;
  });
}

/** A run below `write` cannot be held on Codex. */
export function tierArgs(tier) {
  throw new Error(`provider codex cannot hold the ${tier} tool tier (its hooks fail open); it starts only at write`);
}

/** What a launch of `slot` starts `codex exec` with, up to the prompt: the CLI's own arguments, model, effort and no sandbox. */
export function planFor(provider) {
  return (ctx, slot, env, held) => {
    const { run } = slot;
    if (run?.effort && provider === PROVIDER && !EFFORTS.includes(run.effort)) {
      throw new Error(`provider codex has no effort ${run.effort}; it takes ${EFFORTS.join(', ')}`);
    }
    const own = provider === LOCAL ? ctx.config.codex.local.args : ctx.config.codex.args;
    const model = run?.model ? ['-m', run.model] : [];
    const effort = provider === PROVIDER && run?.effort ? ['-c', `model_reasoning_effort=${run.effort}`] : [];
    const historyTokens = provider === PROVIDER && run?.authorWindow ? ctx.config.contextEconomy?.authorWindow?.historyTokens : undefined;
    const history = [];
    if (Number.isSafeInteger(historyTokens) && historyTokens > 0 && !hasConfigOverride(own, 'model_auto_compact_token_limit')) {
      history.push('-c', `model_auto_compact_token_limit=${historyTokens}`);
      // The Codex worker's system/tool prefix can itself exceed this soft budget. Count only
      // growth after that carried prefix so compaction cannot repeatedly chase an impossible total.
      if (!hasConfigOverride(own, 'model_auto_compact_token_limit_scope')) {
        history.push('-c', 'model_auto_compact_token_limit_scope="body_after_prefix"');
      }
    }
    return { args: [...own, ...model, ...effort, ...history, '--dangerously-bypass-approvals-and-sandbox', ...held.args], env: { ...env, ...held.env } };
  };
}

/** The thread a run's `--json` stream opened with (its first line, `thread.started`), or null. */
export function threadOf(streamFile) {
  try {
    const first = readFileSync(streamFile, 'utf8').split('\n', 1)[0];
    const id = JSON.parse(first)?.thread_id;
    return typeof id === 'string' && /^[A-Za-z0-9-]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * The rollout Codex wrote for a thread (`<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl`), or null. It is
 * the source of a Codex session's usage (the `--json` stream has only the totals), and its thread is the session id the
 * Stop hook reports under: Codex's hook payload names the same rollout as `transcript_path`.
 */
export function rolloutOf(threadId, home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const list = (dir) => {
    try {
      return readdirSync(dir).sort().reverse();
    } catch {
      return [];
    }
  };
  const root = join(home, 'sessions');
  for (const year of list(root)) {
    for (const month of list(join(root, year))) {
      for (const day of list(join(root, year, month))) {
        const name = list(join(root, year, month, day)).find((f) => f.startsWith('rollout-') && f.endsWith(`-${threadId}.jsonl`));
        if (name) return join(root, year, month, day, name);
      }
    }
  }
  return null;
}

export function create(provider) {
  return (ctx) => {
    const { command } = ctx.config.codex;
    const childFile = (n) => ctx.fs(`${ctx.stateDir}/slot-${n}.child.json`);
    const mtime = (path) => {
      try {
        return path ? statSync(path).mtimeMs : null;
      } catch {
        return null;
      }
    };
    const readChild = (n) => {
      try {
        return JSON.parse(readFileSync(childFile(n), 'utf8'));
      } catch {
        return null;
      }
    };
    /** The folder of reply files: one per state dir, so two projects' loops never clear each other's. */
    const replyDir = () => join(tmpdir(), `autoloop-replies-${createHash('sha1').update(String(ctx.stateDir)).digest('hex').slice(0, 8)}`);
    const clear = (dir, prefix) => readdirSync(dir).filter((f) => f.startsWith(prefix)).forEach((f) => rmSync(join(dir, f), { force: true }));
    /** Argv and output files of a launch; the previous run's files of the slot go first. The prompt goes in on stdin (`-`),
     * never in argv: Windows refuses a command line over 32,767 characters. */
    const prepare = ({ launchPlan, slot, prompt, cwd, runId }) => {
      const dir = ctx.fs(ctx.stateDir);
      const replies = replyDir();
      mkdirSync(replies, { recursive: true });
      clear(dir, `slot-${slot.n}.codex.`);
      clear(replies, `slot-${slot.n}.reply.`);
      const streamFile = `${dir}/slot-${slot.n}.codex.${runId}.jsonl`;
      const replyFile = join(replies, `slot-${slot.n}.reply.${runId}.txt`);
      const text = typeof prompt === 'string' ? prompt : `${prompt.system}\n${prompt.user}`;
      return { args: ['exec', '--json', ...launchPlan.args, '-C', cwd, '-o', replyFile, '-'], stdin: text, stdout: streamFile, extra: { streamFile, replyFile } };
    };
    /** The slot's run, as its thread (the session id its usage is reported under) and its rollout; null when it never started one. */
    const run = (slot) => {
      const thread = threadOf(readChild(slot.n)?.streamFile);
      return thread ? { thread, rollout: rolloutOf(thread) } : null;
    };
    const child = createChild(ctx, { command, provider, transcriptMtime: (c) => mtime(c?.streamFile), prepare });
    return {
      provider,
      tierArgs,
      plan: planFor(provider),
      postsFinalReply: provider === LOCAL,
      /** The rollout of the slot's last run, for a usage report it never sent; null when it left none. */
      transcript: (slot) => run(slot)?.rollout ?? null,
      /** The session id that report goes under: the thread, as the Stop hook's payload names it. */
      sessionOf: (slot) => run(slot)?.thread ?? null,
      ...child,
      /** When the run's stream last grew (ms), or null: every item the agent finishes writes a line. */
      activity: (slot) => mtime(readChild(slot.n)?.streamFile),
    };
  };
}
