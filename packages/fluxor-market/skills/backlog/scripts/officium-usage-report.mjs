/**
 * The pure readers of the Officium session report (card://JAVA-1736, from JAVA-245): a Claude Code
 * transcript in, the report `officium-usage.mjs` posts out. No network; counts, models, efforts and times
 * only. TRACKS: a stretch per card, model, effort and test-or-not, plus one per subagent; no card pickup
 * is project overhead (JAVA-1047). Gaps over IDLE_GAP_MS are not work, except test spans (JAVA-983).
 * `longPrompt` is the part spent by calls whose prompt is over 100,000 tokens (JAVA-1844).
 */
import { existsSync, readFileSync } from 'node:fs';
import { testSpans, time } from './officium-usage-tests.mjs';

export const IDLE_GAP_MS = 30 * 60 * 1000;
export const LONG_PROMPT = 100_000;
/** A model whose provider bills long prompts from another size than Claude's (JAVA-2863); every other model splits at LONG_PROMPT. */
const LONG_PROMPT_BY_MODEL = { 'gpt-6.2-sol': 272_000 };
export const longPromptAbove = (model) => LONG_PROMPT_BY_MODEL[model] ?? LONG_PROMPT;
const OFFICIUM_TOOL = 'mcp__officium__query';
const OFFICIUM_TOOL_PREFIX = 'mcp__officium__';

/** Whether a person had a window open (JAVA-1843): false for a supervisor's slot, an explicit 0 or the legacy flag. */
export const attendedFrom = (env) =>
  !(env.AUTOLOOP_SLOT || env.CLAUDE_CODE_SESSION_ATTENDED === '0' || env.JDB_AUTOLOOP === '1');

/** The session's kind (JAVA-1845): `loop` for a slot or the legacy flag, else `interactive`. */
export const kindFrom = (env) => (env.AUTOLOOP_SLOT || env.JDB_AUTOLOOP === '1' ? 'loop' : 'interactive');

const readingOf = (line) => {
  try {
    const reading = JSON.parse(line);
    return typeof reading?.at === 'string' && !Number.isNaN(Date.parse(reading.at)) && typeof reading.fiveHour === 'number' ? reading : null;
  } catch {
    return null;
  }
};

const readingsIn = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').map(readingOf).filter(Boolean) : []);

/**
 * The plan's quota readings the status line logged (JAVA-1845): the session's own file and, inside the
 * span {start, end} in ms, the account's. Sorted by time; null when there is none.
 */
export function quotaFrom(dir, session, span = null) {
  const own = readingsIn(`${dir}/${session}.jsonl`);
  const shared = span ? readingsIn(`${dir}/account.jsonl`).filter((r) => span.start <= Date.parse(r.at) && Date.parse(r.at) <= span.end) : [];
  const readings = [...own, ...shared].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return readings.length > 0 ? { readings } : null;
}
export function parseLines(text) {
  const result = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      result.push(JSON.parse(line));
    } catch {
      // A line cut by a write in progress: the next Stop reads it whole.
    }
  }
  return result;
}
const realModel = (model) => typeof model === 'string' && model !== '' && !model.startsWith('<');
const tierOf = (entry) => (typeof entry.serviceTier === 'string' && entry.serviceTier !== '' ? entry.serviceTier.slice(0, 20) : null);
const effortOf = (entry) => (typeof entry.effort === 'string' && entry.effort !== '' ? entry.effort.slice(0, 20) : null);
/**
 * A message's cache writes by TTL bucket (JAVA-1777). A line with no `cache_creation` object (an older
 * Claude Code) has its writes in the 5-minute bucket, the API's default TTL.
 */
function cacheWritesOf(usage = {}) {
  if (!usage.cache_creation) return { cacheWrite5mTokens: usage.cache_creation_input_tokens ?? 0, cacheWrite1hTokens: 0 };
  return {
    cacheWrite5mTokens: usage.cache_creation.ephemeral_5m_input_tokens ?? 0,
    cacheWrite1hTokens: usage.cache_creation.ephemeral_1h_input_tokens ?? 0,
  };
}

const COUNTS = ['tokensIn', 'cachedTokensIn', 'tokensOut', 'cacheWrite5mTokens', 'cacheWrite1hTokens'];
const NO_LONG = Object.fromEntries(COUNTS.map((name) => [name, 0]));
const ZERO = { ...NO_LONG, reasoningTokens: 0, longPrompt: NO_LONG };

function tokensOf(usage = {}, model = null) {
  const spent = {
    tokensIn: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    cachedTokensIn: usage.cache_read_input_tokens ?? 0,
    tokensOut: usage.output_tokens ?? 0,
    ...cacheWritesOf(usage),
  };
  // A call whose whole prompt is strictly over its model's threshold is billed at the long rates (JAVA-1844, JAVA-2863).
  const long = spent.tokensIn + spent.cachedTokensIn > longPromptAbove(model);
  return { ...spent, reasoningTokens: usage.output_tokens_details?.thinking_tokens ?? 0, longPrompt: long ? spent : NO_LONG };
}

const sum = (a, b, names) => Object.fromEntries(names.map((name) => [name, a[name] + b[name]]));
const add = (a, b) => ({ ...sum(a, b, [...COUNTS, 'reasoningTokens']), longPrompt: sum(a.longPrompt, b.longPrompt, COUNTS) });

/**
 * What a track's counts are (JAVA-2603): `unknown` when any of its model calls carried no usage, so its counts are a
 * floor and the session stays pending until a complete report reconciles it; `verified-zero` when it made no model
 * call at all, the only way a track says zero; nothing (known) otherwise.
 */
export const usageOf = (calls, unknown) => (unknown > 0 ? { usage: 'unknown' } : calls === 0 ? { usage: 'verified-zero' } : {});

/** The report's sequence number: the transcript lines it read, main and subagents, which only grow (JAVA-2603). */
export const seqOf = (...texts) => texts.reduce((n, text) => n + String(text ?? '').split('\n').filter((l) => l.trim()).length, 0);

/** One entry per model call, at its first line's time, with its last line's usage. */
function messages(entries) {
  const byId = new Map();
  for (const entry of entries) {
    const message = entry.message;
    if (entry.type !== 'assistant' || !message?.id || !realModel(message.model)) continue;
    const at = time(entry);
    const seen = byId.get(message.id);
    if (seen) {
      seen.usage = message.usage ?? seen.usage;
    } else if (at !== null) {
      byId.set(message.id, { at, model: message.model, effort: effortOf(entry), serviceTier: tierOf(entry), usage: message.usage });
    }
  }
  return [...byId.values()].sort((a, b) => a.at - b.at);
}

const identity = (value) => typeof value === 'string' && value.trim() !== '' ? value : null;

function operationOf(block) {
  if (block?.type !== 'tool_use' || typeof block.name !== 'string') return null;
  if (block.name === OFFICIUM_TOOL) return block.input;
  if (!block.name.startsWith(OFFICIUM_TOOL_PREFIX)) return null;
  return { operation: block.name.slice(OFFICIUM_TOOL_PREFIX.length).replace('_', '.'), params: block.input };
}

/** Only JSON objects from a successful MCP reply can supply a resumed checkpoint. */
function replyObject(content) {
  if (typeof content === 'string') {
    try { return replyObject(JSON.parse(content)); } catch { return null; }
  }
  if (Array.isArray(content)) {
    const texts = content.filter((block) => block?.type === 'text');
    return texts.length === 1 ? replyObject(texts[0].text) : null;
  }
  if (!content || typeof content !== 'object' || content.isError || content.error) return null;
  if (content.structuredContent) return replyObject(content.structuredContent);
  if (content.content) return replyObject(content.content);
  return content;
}

function resumedCard(unit) {
  const sweep = unit?.sweep;
  if (sweep?.phase !== 'action') return null;
  if (sweep.next != null) return identity(sweep.next);
  const active = (Array.isArray(sweep.checkpoints) ? sweep.checkpoints : [])
    .filter((child) => child?.state === 'in_progress');
  return active.length === 1 ? identity(active[0].key) ?? identity(active[0].id) : null;
}

/** Card starts and correlated action-sweep replies, in transcript order (card://JAVA-2653). */
function pickups(entries, project) {
  const result = [];
  const reads = new Map();
  const pick = (at, projectId, card) => {
    if (at !== null && identity(projectId) && identity(card)) result.push({ at, projectId, card });
  };
  for (const entry of entries) {
    const at = time(entry);
    for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
      if (entry.type === 'assistant') {
        const call = operationOf(block);
        if (!call) continue;
        const { operation } = call;
        const params = call.params ?? {};
        const picks =
          (operation === 'cards.setRunState' && params.runState === 'running') ||
          (operation === 'cards.setActivelyWorking' && (params.activelyWorking === true || params.working === true)) ||
          (operation === 'cards.move' && params.status === 'doing') ||
          (operation === 'cards.setCheckpoint' && params.state === 'in_progress');
        if (picks) pick(at, params.projectId ?? project, params.cardId);
        if ((operation === 'cards.unit' || operation === 'cards.next') && identity(block.id)) reads.set(block.id, params);
      } else if (entry.type === 'user' && block?.type === 'tool_result' && reads.has(block.tool_use_id)) {
        const params = reads.get(block.tool_use_id);
        reads.delete(block.tool_use_id);
        if (block.is_error) continue;
        const unit = replyObject(block.content);
        pick(at, params.projectId ?? unit?.projectId ?? project, resumedCard(unit));
      }
    }
  }
  return result.sort((a, b) => a.at - b.at);
}
/** The stretches with no gap over IDLE_GAP_MS between one transcript line and the next; a gap a test
 *  span covers whole is not idle. */
function activeIntervals(entries, spans = []) {
  const covered = (from, to) => spans.some((span) => span.start <= from && to <= span.end);
  const times = [
    ...entries.map(time).filter((at) => at !== null),
    ...spans.flatMap((span) => [span.start, span.end]),
  ].sort((a, b) => a - b);
  const result = [];
  for (const at of times) {
    const last = result.at(-1);
    if (last && (at - last.end <= IDLE_GAP_MS || covered(last.end, at))) last.end = at;
    else result.push({ start: at, end: at });
  }
  return result;
}

const lastAtOrBefore = (items, at) => {
  let found;
  for (const item of items) {
    if (item.at <= at) found = item;
    else break;
  }
  return found;
};

function subagentTrack(entries, meta, cardAt) {
  const calls = messages(entries);
  const times = entries.map(time).filter((at) => at !== null);
  if (calls.length === 0 || times.length === 0) return null;
  const start = Math.min(...times);
  const outByModel = new Map();
  let tokens = ZERO;
  let unknown = 0;
  for (const call of calls) {
    const spent = tokensOf(call.usage, call.model);
    tokens = add(tokens, spent);
    if (call.usage == null) unknown += 1;
    outByModel.set(call.model, (outByModel.get(call.model) ?? 0) + spent.tokensOut + 1);
  }
  const model = [...outByModel.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const effort = calls.findLast((call) => call.effort !== null)?.effort ?? null;
  const label = [meta?.agentType, meta?.description].filter(Boolean).join(': ') || 'subagent';
  const card = cardAt(start);
  return {
    projectId: card.projectId,
    card: card.card,
    subagent: label.slice(0, 200),
    model,
    effort,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(Math.max(...times)).toISOString(),
    ...contextOf(model, calls.findLast((call) => call.serviceTier !== null)?.serviceTier ?? null),
    ...tokens,
    ...usageOf(calls.length, unknown),
  };
}

/** The facts a price is chosen by (JAVA-2863): the threshold the track's long part was split at and, when the client reported one, its service tier. A model split at the default 100,000 (Claude) reports no threshold: the server reads an unrecorded one as that, for Claude only. */
const contextOf = (model, serviceTier) => ({
  ...(model in LONG_PROMPT_BY_MODEL ? { longPromptAbove: LONG_PROMPT_BY_MODEL[model] } : {}),
  ...(serviceTier ? { serviceTier } : {}),
});

/** The MCP server a tool belongs to (`mcp__<server>__<tool>`), or `builtin` (JAVA-1854). */
const serverOf = (name) => (/^mcp__(.+?)__/.exec(String(name ?? ''))?.[1] ?? 'builtin');

/** The tool surface of the first request shape, grouped by server; null when the client wrote none. */
function toolSurface(entries) {
  const tools = entries.find((entry) => entry.type === 'api-request-shape')?.shape?.tools;
  if (!Array.isArray(tools)) return null;
  const byServer = new Map();
  for (const tool of tools) {
    const row = byServer.get(serverOf(tool?.name)) ?? { server: serverOf(tool?.name), tools: 0, chars: 0, deferred: 0 };
    row.tools += 1;
    row.chars += JSON.stringify(tool ?? {}).length;
    if (tool?.defer_loading === true) row.deferred += 1;
    byServer.set(row.server, row);
  }
  return [...byServer.values()];
}

/**
 * What a session started with (JAVA-1854): the first model call's input and cache split, the client
 * version that wrote it and the tool surface per MCP server. Null when the session made no model call.
 */
export function startContext(entries) {
  const first = entries.find((entry) => entry.type === 'assistant' && entry.message?.id && realModel(entry.message.model));
  if (!first) return null;
  const usage = first.message.usage ?? {};
  const writes = cacheWritesOf(usage);
  return {
    clientVersion: typeof first.version === 'string' ? first.version.slice(0, 40) : null,
    model: first.message.model,
    inputTokens: usage.input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    ...writes,
    tools: toolSurface(entries),
  };
}

/**
 * The report for a session, or null when it picked no card up and its project is unknown.
 * @param main the main transcript's lines, parsed
 * @param subagents [{entries, meta}] per subagent transcript
 * @param project the project the session belongs to (backlog.json), which owns the time no card picked up
 * @param attended whether a person had a window open while it ran (JAVA-1047)
 * @param kind `loop` or `interactive` (JAVA-1845); quota the plan's readings, or null
 */
export function sessionReport({ main, confirmed = null, subagents = [], session, machine, project = null, attended = true, kind = null, quota = null, seq = null }) {
  const own = main.filter((entry) => entry.isSidechain !== true);
  const picked = pickups(own, project);
  if (picked.length === 0 && !project) return null;
  const historical = own.find(e => e.claimedCard)?.claimedCard;
  const overhead = { projectId: project, card: confirmed === false || (confirmed && historical && historical !== confirmed) ? null : confirmed ?? historical ?? null };
  const calls = messages(own);
  const spans = testSpans(own);
  const testAt = (at) => spans.some((span) => span.start <= at && at < span.end);
  const cardAt = (at) => lastAtOrBefore(picked, at) ?? picked[0] ?? overhead;
  const callAt = (at) => lastAtOrBefore(calls, at) ?? calls[0];
  const keyAt = (at) => {
    const card = cardAt(at);
    const call = callAt(at);
    return {
      projectId: card.projectId,
      card: card.card,
      model: call?.model ?? null,
      effort: call?.effort ?? null,
      serviceTier: call?.serviceTier ?? null,
      test: testAt(at),
    };
  };
  const sameKey = (a, b) =>
    a.projectId === b.projectId &&
    a.card === b.card &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.serviceTier === b.serviceTier &&
    a.test === b.test;

  const tracks = [];
  for (const { start, end } of activeIntervals(own, spans)) {
    const cuts = new Set([start, end]);
    for (const edge of spans.flatMap((span) => [span.start, span.end])) if (edge > start && edge < end) cuts.add(edge);
    for (const item of [...picked, ...calls]) if (item.at > start && item.at < end) cuts.add(item.at);
    const points = [...cuts].sort((a, b) => a - b);
    const pieces = points.length === 1 ? [[start, start]] : points.slice(1).map((to, i) => [points[i], to]);
    for (const [from, to] of pieces) {
      const key = keyAt(from);
      const last = tracks.at(-1);
      if (last && last.end === from && sameKey(last, key)) last.end = to;
      else tracks.push({ ...key, start: from, end: to, tokens: ZERO, calls: 0, unknown: 0 });
    }
  }
  for (const call of calls) {
    const key = keyAt(call.at);
    let track = tracks.find((t) => sameKey(t, key) && t.start <= call.at && call.at <= t.end);
    // A call that is the last line before an idle gap, and changes card or model, ends every span it
    // could belong to: it gets a stretch of no length to carry its tokens.
    if (!track) tracks.push((track = { ...key, start: call.at, end: call.at, tokens: ZERO, calls: 0, unknown: 0 }));
    track.tokens = add(track.tokens, tokensOf(call.usage, call.model));
    track.calls += 1;
    if (call.usage == null) track.unknown += 1;
  }
  tracks.sort((a, b) => a.start - b.start);

  const report = tracks.map((t) => ({
    projectId: t.projectId,
    card: t.card,
    subagent: null,
    model: t.model,
    effort: t.effort,
    startedAt: new Date(t.start).toISOString(),
    endedAt: new Date(t.end).toISOString(),
    ...(t.test ? { concept: 'test' } : {}),
    ...contextOf(t.model, t.serviceTier),
    ...t.tokens,
    ...usageOf(t.calls, t.unknown),
  }));
  for (const { entries, meta } of subagents) {
    const track = subagentTrack(entries, meta, cardAt);
    if (track) report.push(track);
  }
  const start = startContext(own);
  return { session, machine, attended, kind, quota, ...(seq == null ? {} : { seq }), ...(start ? { start } : {}), tracks: report };
}
