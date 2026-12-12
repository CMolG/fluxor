/**
 * A Codex rollout (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`) read as the Claude Code transcript lines the
 * report reader takes (card://JAVA-2843). Pure: lines in, lines out, counts only; no prompt, reply or tool I/O.
 *
 * A rollout carries cumulative `event_msg` `token_count` events (`info.total_token_usage`) and a `turn_context`
 * with the model and effort. Each growth of the total is one model call, so it becomes one assistant line at that
 * event's time with the delta as its usage. Codex's `input_tokens` includes the cached ones and Claude's does not,
 * so the cached part moves to `cache_read_input_tokens`; its output includes the reasoning, as Claude's does.
 *
 * Codex calls MCP tools from inside its `exec` code tool (`tools.mcp__officium__query({operation, params})`), so the
 * rollout has no tool call of its own for them. Each such call becomes a `tool_use` line carrying only the operation
 * and the fields that pick a card up (project, card, run state, actively working, status), so its tokens go to the
 * card the session took instead of the project's overhead. The rest of the code is never read.
 *
 * Codex keeps the card in a variable as often as not (`params: {...base, runState: "running"}`), so a call without a
 * literal card or project takes the last literal one the session wrote, in any cell: `keyOrId: "CXE-3"` in a
 * `cards.get`, or `projectId: "<uuid>"` in an object it stored (seen in a real review rollout, 2026-12-03).
 */

/** Whether the lines are a Codex rollout: it opens with a `session_meta` line, which no Claude transcript has. */
export const isCodexRollout = (entries) => entries.some((entry) => entry?.type === 'session_meta' || entry?.type === 'turn_context');

const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'];
const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

const OFFICIUM_CALL = 'mcp__officium__query';
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const CARD = `[A-Z][A-Z0-9]*-\\d+|${UUID}`;
const literal = (field, value) => new RegExp(`\\b(?:${field})\\s*:\\s*["'\`](${value})["'\`]`, 'g');
const quoted = (segment, field, value = '[^"\'`]+') => new RegExp(literal(field, value).source).exec(segment)?.[1];
const lastLiteral = (text, field, value) => [...text.matchAll(literal(field, value))].at(-1)?.[1];

/**
 * The Officium calls one `exec` code cell makes, each as the dispatcher's `{operation, params}` (JAVA-2843).
 * `seen` carries the last literal project and card across cells; a call without its own literal takes them.
 */
export function officiumCalls(code, projectId = null, seen = {}) {
  const text = String(code ?? '');
  const parts = text.split(`${OFFICIUM_CALL}(`);
  const learn = (upTo) => {
    seen.projectId = lastLiteral(upTo, 'projectId', UUID) ?? seen.projectId;
    seen.cardId = lastLiteral(upTo, 'cardId|keyOrId|key', CARD) ?? seen.cardId;
  };
  learn(parts[0]);
  return parts.slice(1).map((call) => {
    const operation = quoted(call, 'operation', '[a-z]+\\.[A-Za-z.]+');
    learn(call);
    if (!operation) return null;
    const params = { projectId: seen.projectId ?? projectId, cardId: seen.cardId ?? null };
    const runState = quoted(call, 'runState');
    const status = quoted(call, 'status');
    const state = quoted(call, 'state');
    if (state) params.state = state;
    if (runState) params.runState = runState;
    if (status) params.status = status;
    if (/\b(activelyWorking|working)\s*:\s*true\b/.test(call)) params.activelyWorking = true;
    return { operation, params };
  }).filter(Boolean);
}

// Older workers delegated the board operation, but recorded the local claim's own receipt.
// Require a paired command and successful result. A prompt, a suggestion or a rejected claim
// supplies no evidence. Direct board pickups still take priority in sessionReport.
function singleClaim(entries) {
  const requests = new Map(), keys = new Set(), unverified = new Set();
  for (const entry of entries) {
    const p = entry?.payload;
    if (entry?.type !== 'response_item' || !p?.call_id) continue;
    if (p.type === 'custom_tool_call' && p.name === 'exec') {
      const match = /(?:^|[\s"'])node\s+\.harness\/skills\/autoloop\/scripts\/autoloop\.mjs\s+claim\s+([A-Za-z][A-Za-z0-9]*-[1-9]\d*)(?=["'\s;]|$)/.exec(p.input);
      if (match) requests.set(p.call_id, match[1]);
    }
    const key = requests.get(p.call_id);
    if (!key || p.type !== 'custom_tool_call_output') continue;
    requests.delete(p.call_id);
    for (const block of Array.isArray(p.output) ? p.output : [p.output]) {
      const raw = typeof block === 'string' ? block : block?.text;
      if (typeof raw !== 'string' || !raw.includes('claimed ')) continue;
      for (const line of raw.split('\n')) {
        if (line.trim() === 'claimed ' + key) unverified.add(key);
        let reply;
        try { reply = JSON.parse(line); } catch { continue; }
        if (reply?.exit_code === 0 && reply.output?.trim?.() === 'claimed ' + key) keys.add(key);
      }
    }
  }
  return keys.size === 1 && [...unverified].every(key => keys.has(key)) ? [...keys][0] : null;
}

export function codexEntries(entries, { projectId = null } = {}) {
  const lines = [];
  const seen = {};
  let model = null;
  let effort = null;
  let version = null;
  let serviceTier = null;
  let before = Object.fromEntries(FIELDS.map((name) => [name, 0]));
  entries.forEach((entry, i) => {
    const payload = entry?.payload ?? {};
    // Every line keeps its time, so the activity spans see the whole session and not only its model calls.
    lines.push({ type: 'codex', timestamp: entry?.timestamp });
    if (entry?.type === 'response_item' && payload.type === 'custom_tool_call' && payload.name === 'exec') {
      const content = officiumCalls(payload.input, projectId, seen).map((input) => ({ type: 'tool_use', name: OFFICIUM_CALL, input }));
      if (content.length > 0) lines.push({ type: 'assistant', timestamp: entry.timestamp, message: { content } });
      return;
    }
    if (entry?.type === 'session_meta' && typeof payload.cli_version === 'string') {
      // The client that wrote the session, as Claude Code's `version`: the server needs it on a report's start.
      version = `codex ${payload.cli_version}`.slice(0, 40);
      return;
    }
    if (entry?.type === 'event_msg' && payload.type === 'thread_settings_applied') {
      // The service tier the thread runs at (JAVA-2863); null or absent means Codex reported none.
      const tier = payload.thread_settings?.service_tier;
      serviceTier = typeof tier === 'string' && tier !== '' ? tier : null;
      return;
    }
    if (entry?.type === 'turn_context') {
      model = typeof payload.model === 'string' ? payload.model : model;
      effort = typeof payload.effort === 'string' ? payload.effort : effort;
      return;
    }
    const total = entry?.type === 'event_msg' && payload.type === 'token_count' ? payload.info?.total_token_usage : null;
    if (!total || !model) return;
    const now = Object.fromEntries(FIELDS.map((name) => [name, count(total[name])]));
    const delta = Object.fromEntries(FIELDS.map((name) => [name, Math.max(0, now[name] - before[name])]));
    before = now;
    if (FIELDS.every((name) => delta[name] === 0)) return;
    const cached = Math.min(delta.cached_input_tokens, delta.input_tokens);
    lines.push({
      type: 'assistant',
      timestamp: entry.timestamp,
      effort,
      version,
      ...(serviceTier ? { serviceTier } : {}),
      message: {
        id: `codex-${i}`,
        model,
        usage: {
          input_tokens: Math.max(0, delta.input_tokens - cached - delta.cache_write_input_tokens),
          cache_creation_input_tokens: delta.cache_write_input_tokens,
          cache_read_input_tokens: cached,
          output_tokens: delta.output_tokens,
          output_tokens_details: { thinking_tokens: delta.reasoning_output_tokens },
        },
      },
    });
  });
  const claimed = projectId && singleClaim(entries);
  if (claimed && lines.length) lines[0].claimedCard = claimed;
  return lines;
}
