// The on-demand meter: current input (fresh and cached), output, elapsed and, only where the transcript states it, cost.
// It reads the transcript the session already writes (Claude's JSONL, Codex's rollout) and guesses nothing: a transcript
// with no usage is `known: false`, not zeros. The Claude context formula is micro-sweep.mjs's `contextOf`; the Codex
// rollout is found with the launcher's own `rolloutOf`.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { projectDirName } from './launchers/claude-code.mjs';
import { rolloutOf } from './launchers/codex.mjs';
import { parseLines, round } from './metrics/session.mjs';

/** The rollout of a Codex thread under `home` (default `$CODEX_HOME`, else `~/.codex`), or null. */
export const rolloutPath = (thread, home) => rolloutOf(thread, home);

/**
 * THIS instance's Claude transcript: the one file of the given session in the checkout's project folder, never a sum or a
 * pick among older sessions. `sessionId` comes from the launcher (`AUTOLOOP_SESSION_ID`, `--session-id`, or the JSON of
 * `AUTOLOOP_SESSION_FILE` / `--session-file` with a `sessionId`). Returns null when it is unknown or not written yet.
 */
export function claudeTranscript({ cwd, sessionId, configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude') }) {
  if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const file = join(configDir, 'projects', projectDirName(realpathOr(cwd)), `${sessionId}.jsonl`);
  return existsSync(file) ? file : null;
}

/** The session id a launcher stored in a JSON file (`{"sessionId": "..."}`), or null. */
export function sessionIdFromFile(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')).sessionId ?? null; } catch { return null; }
}

const realpathOr = (p) => { try { return realpathSync(p); } catch { return p; } };

const sum = (...n) => n.reduce((a, b) => a + (b ?? 0), 0);
const claudeInput = u => sum(u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens);

function claude(rows) {
  const byId = new Map();
  let cost = null;
  rows.forEach((d, i) => {
    if (d.type === 'cost-state' && Number.isFinite(d.totalCostUSD)) cost = Math.max(cost ?? 0, d.totalCostUSD);
    const m = d.message;
    if (d.type === 'assistant' && m?.usage) byId.set(m.id ?? `row-${i}`, m.usage);
  });
  const usages = [...byId.values()];
  if (!usages.length) return null;
  const last = usages.at(-1);
  const input = claudeInput(last);
  const cached = last.cache_read_input_tokens ?? 0;
  const output = sum(...usages.map(u => u.output_tokens));
  const totalInput = sum(...usages.map(claudeInput));
  const totalCached = sum(...usages.map(u => u.cache_read_input_tokens));
  return { current: { input, fresh: input - cached, cached }, output, turns: usages.length, window: null, costUSD: cost,
    firstInput: claudeInput(usages[0]), total: { fresh: totalInput - totalCached, cached: totalCached, output, gross: totalInput + output } };
}

function codex(rows) {
  const infos = rows.filter((d) => d.payload?.type === 'token_count' && d.payload.info).map((d) => d.payload.info);
  if (!infos.length) return null;
  const last = infos.at(-1);
  const input = last.last_token_usage?.input_tokens ?? 0;
  const cached = Math.min(last.last_token_usage?.cached_input_tokens ?? 0, input);
  const total = last.total_token_usage;
  return { current: { input, fresh: input - cached, cached }, output: total?.output_tokens ?? 0, turns: infos.length,
    window: last.model_context_window ?? null, costUSD: null, firstInput: infos[0].last_token_usage?.input_tokens ?? null,
    total: total ? { fresh: total.input_tokens - (total.cached_input_tokens ?? 0), cached: total.cached_input_tokens ?? 0,
      output: total.output_tokens ?? 0, gross: total.input_tokens + (total.output_tokens ?? 0) } : null };
}

/** One meter reading from a transcript's text. `client`: 'claude' or 'codex'. `now` (ms) closes the elapsed time. */
export function meterFromText(text, { client, now } = {}) {
  const rows = parseLines(text);
  const stamps = rows.map((d) => Date.parse(d.timestamp ?? '')).filter(Number.isFinite);
  const base = { client, known: false, current: null, output: null, turns: 0, window: null, costUSD: null,
    elapsedSeconds: stamps.length ? round(((now ?? Math.max(...stamps)) - Math.min(...stamps)) / 1000, 0) : null };
  const read = (client === 'codex' ? codex : claude)(rows);
  const threadId = client === 'codex' && rows.find(row => row.type === 'session_meta')?.payload?.id;
  if (threadId) base.threadId = threadId;
  return read ? { ...base, ...read, known: true } : base;
}

export const meterFromFile = (file, opts) => meterFromText(readFileSync(file, 'utf8'), opts);

/** One line for a worker. */
export function renderMeter(m) {
  if (!m.known) return `meter: no usage in the transcript yet (${m.client})`;
  const w = m.window ? ` of ${m.window}` : '';
  const cost = m.costUSD === null ? 'cost unknown' : `$${m.costUSD}`;
  const total = m.total ? ` | session ${m.total.gross} gross (${m.total.fresh} fresh, ${m.total.cached} cached)` : '';
  return `context ${m.current.input}${w} tokens (fresh ${m.current.fresh}, cached ${m.current.cached}; first input ${m.firstInput ?? '?'})${total} | output ${m.output} | ${m.turns} turns | ${m.elapsedSeconds ?? '?'}s | ${cost}`;
}
