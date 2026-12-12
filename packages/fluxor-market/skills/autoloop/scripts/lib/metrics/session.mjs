// What one loop session's transcript (Claude Code JSONL) says about the session itself: its time, cost, turns, the run
// it was launched on, how it ended, what kind of work it did, and the tracker calls it made with their errors. Every
// tracker fact goes through the adapter (see references/writing-an-adapter.md, "Metrics adapter"). A transcript is
// personal data that stays on its machine: only the records built here leave this module.
import { basename } from 'node:path';

const CLI = /autoloop\.mjs\s+(done|idle|relaunch|claim|begin|publish|release|integrate)\b([^\n;&|]*)/g;
const RUN = /runs model `([^`]+)` with effort `([^`]+)`/;

export function parseLines(text) {
  return text.split('\n').filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

export const bodyOf = (part) => (typeof part.content === 'string' ? part.content : JSON.stringify(part.content));

/** One transcript as a session record; null when it holds no timestamps. `mcpCalls` is `[{op, error}]`, in order. */
export function readSession(text, file, adapter) {
  const lines = parseLines(text);
  const stamps = lines.map((d) => Date.parse(d.timestamp ?? '')).filter(Number.isFinite);
  if (!stamps.length) return null;
  const seen = { cost: 0, turns: 0, prompt: '', commits: 0, walls: 0, setWorkflow: false, integrated: false,
    planned: false };
  const calls = new Map();
  const mcpCalls = [];
  const cli = [];
  const sweeps = new Set();
  const checkpoints = [];
  for (const d of lines) {
    if (d.type === 'cost-state') seen.cost = Math.max(seen.cost, d.totalCostUSD ?? 0);
    if (d.type === 'api-request') seen.turns += 1;
    const content = d.message?.content;
    if (d.type === 'user' && typeof content === 'string' && !seen.prompt && RUN.test(content)) seen.prompt = content;
    if (d.type === 'assistant' && Array.isArray(content)) {
      for (const c of content.filter((part) => part.type === 'tool_use')) {
        calls.set(c.id, c);
        const command = c.input?.command ?? '';
        for (const m of command.matchAll(CLI)) cli.push({ verb: m[1], args: m[2].trim() });
        if (/\bgit\b[^\n|;&]*\bcommit\b/.test(command)) seen.commits += 1;
      }
    }
    if (d.type !== 'user' || !Array.isArray(content)) continue;
    for (const x of content) {
      const tracker = x.type === 'tool_result' ? adapter.call(calls.get(x.tool_use_id)?.input) : null;
      if (!tracker) continue;
      const body = bodyOf(x);
      const error = adapter.failed(body);
      mcpCalls.push({ op: tracker.op, error });
      if (error) continue;
      const { event, state } = adapter.classify(tracker.op, tracker.params);
      if (event === 'workflow') seen.setWorkflow = true;
      if (event === 'plan') seen.planned = true;
      if (event === 'wall') seen.walls += 1;
      if (event === 'checkpoint') checkpoints.push(state);
      if (event === 'integrated') seen.integrated = true;
      adapter.sweepKeys(body).forEach((key) => sweeps.add(key));
    }
  }
  const run = seen.prompt.match(RUN);
  const ending = [...cli].reverse().find((c) => ['done', 'idle', 'relaunch'].includes(c.verb));
  const begun = cli.filter((c) => c.verb === 'begin').map((c) => c.args.split(/\s+/)[0]);
  const session = {
    id: basename(file, '.jsonl').slice(0, 8),
    slot: Number(file.match(/loop-(\d+)/)?.[1] ?? 0),
    startedAt: new Date(Math.min(...stamps)).toISOString(),
    minutes: round((Math.max(...stamps) - Math.min(...stamps)) / 60_000),
    cost: round(seen.cost),
    turns: seen.turns,
    model: run?.[1] ?? 'unknown',
    effort: run?.[2] ?? 'unknown',
    ended: ending?.verb ?? 'none',
    commits: seen.commits,
    walls: seen.walls,
    mcpCalls,
  };
  session.kind = kindOf({ ...session, ...seen, begun, sweeps, checkpoints, cli });
  // A sweep that commits and then ends with `done` while it never completed a checkpoint and raised no wall left its
  // epic open: the next session resumes it, paying a start again. One that ends with no commit refused its unit,
  // which is not an early quit.
  session.earlyQuit = session.kind === 'sweep' && session.ended === 'done' && session.commits > 0
    && !checkpoints.includes('completed') && seen.walls === 0;
  return session;
}

function kindOf(s) {
  if (s.ended === 'relaunch' && s.commits === 0 && !s.setWorkflow) return 'relaunch';
  if (s.ended === 'idle') return 'idle';
  if (s.setWorkflow) return 'workflow';
  if (s.integrated || s.cli.some((c) => c.verb === 'integrate')) return 'review';
  if (s.checkpoints.length || s.begun.some((key) => s.sweeps.has(key))) return 'sweep';
  if (s.begun.length) return 'build';
  return s.planned ? 'refine' : 'none';
}

export const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
