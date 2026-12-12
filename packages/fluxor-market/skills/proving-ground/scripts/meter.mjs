#!/usr/bin/env node
// Ported from JAVA-1046 meter (D4): one meter for both arms. Usage:
//   node meter.mjs <transcript.jsonl|dir> [...]   -> JSON on stdout
// Transcripts are Claude Code session files (subagent files under <session>/subagents are picked up).
// Reuses the idle-gap and test-span rules of the harness's usage hook (IDLE_GAP_MS, testSpans).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOOK = process.env.USAGE_HOOK ?? `${process.env.PG_REPO ?? process.cwd()}/.harness/skills/backlog/scripts/officium-usage.mjs`;
const { IDLE_GAP_MS, testSpans } = await import(pathToFileURL(HOOK).href);

// USD per million tokens. Input/output from the claude-api skill table (2026-10-06). Cache read = 0.1x input and cache write 5m = 1.25x, 1h = 2x input: fitted exactly on two Sonnet 5.5 runs against the CLI's own costUSD (the skill table's 0.20 read price for Sonnet 5.5 is wrong by that fit).
const PRICES = {
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.1 },
  'claude-sonnet-5': { in: 2, out: 10, read: 0.1 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, read: 0.01 },
  // JAVA-1757: read 0.2 (0.05x, like Sonnet 5.5), fitted exactly on two Opus 5.5 bg sessions against the CLI's own cost-state
  // (1.222 and 0.679 USD); two longer sessions stay 5-7% above this formula (unexplained), hence `clientUsd` below.
  'claude-opus-5-5': { in: 4, out: 20, read: 0.2 },
  'claude-opus-5': { in: 5, out: 25, read: 0.5 },
  'claude-fable-5-1': { in: 10, out: 50, read: 1 },
};

const lines = (text) =>
  text.split('\n').flatMap((l) => {
    if (!l.trim()) return [];
    try { return [JSON.parse(l)]; } catch { return []; }
  });
const at = (e) => { const t = Date.parse(e?.timestamp ?? ''); return Number.isNaN(t) ? null : t; };

function files(path) {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(join(path, d.name)) : d.name.endsWith('.jsonl') ? [join(path, d.name)] : []);
}

function activeMs(entries, spans) {
  const covered = (from, to) => spans.some((s) => s.start <= from && to <= s.end);
  const times = [...entries.map(at).filter((t) => t !== null), ...spans.flatMap((s) => [s.start, s.end])].sort((a, b) => a - b);
  let total = 0, last = null;
  for (const t of times) {
    if (last !== null && (t - last <= IDLE_GAP_MS || covered(last, t))) total += t - last;
    last = t;
  }
  return total;
}

const byModel = new Map();
const seen = new Map(); // message id -> usage (last line wins, as in the hook)
const all = [];
let prompts = 0, promptChars = 0;
const clientCost = new Map(); // sessionId -> last cost-state totalCostUSD: the client's own API-equivalent figure (bg sessions have no result event)
for (const arg of process.argv.slice(2)) {
  for (const file of files(arg)) {
    const entries = lines(readFileSync(file, 'utf8'));
    all.push(...entries.filter((e) => e.isSidechain !== true || true));
    for (const e of entries) {
      if (e.type === 'cost-state' && e.sessionId && typeof e.totalCostUSD === 'number') clientCost.set(e.sessionId, e.totalCostUSD);
      if (e.type === 'user' && !e.isSidechain && typeof e.message?.content === 'string' && !e.isMeta) {
        prompts++; promptChars += e.message.content.length;
      }
      const m = e.message;
      if (e.type !== 'assistant' || !m?.id || typeof m.model !== 'string' || m.model.startsWith('<')) continue;
      seen.set(m.id, { model: m.model, effort: e.effort ?? null, usage: m.usage ?? seen.get(m.id)?.usage });
    }
  }
}
for (const { model, effort, usage = {} } of seen.values()) {
  const key = `${model}|${effort ?? '?'}`;
  const c = byModel.get(key) ?? { model, effort, calls: 0, fresh: 0, write5m: 0, write1h: 0, read: 0, out: 0, thinking: 0 };
  const cc = usage.cache_creation ?? {};
  const write = usage.cache_creation_input_tokens ?? 0;
  c.calls++;
  c.fresh += usage.input_tokens ?? 0;
  c.write1h += cc.ephemeral_1h_input_tokens ?? 0;
  c.write5m += cc.ephemeral_5m_input_tokens ?? (cc.ephemeral_1h_input_tokens === undefined ? write : 0);
  c.read += usage.cache_read_input_tokens ?? 0;
  c.out += usage.output_tokens ?? 0;
  c.thinking += usage.output_tokens_details?.thinking_tokens ?? 0;
  byModel.set(key, c);
}
const rows = [...byModel.values()].map((c) => {
  const p = PRICES[c.model];
  const usd = p ? (c.fresh * p.in + c.write5m * p.in * 1.25 + c.write1h * p.in * 2 + c.read * p.read + c.out * p.out) / 1e6 : null;
  return { ...c, usd };
});
const times = all.map(at).filter((t) => t !== null);
const spans = testSpans(all);
const active = activeMs(all, spans);
console.log(JSON.stringify({
  models: rows,
  usd: rows.every((r) => r.usd !== null) ? rows.reduce((s, r) => s + r.usd, 0) : null,
  unpriced: rows.filter((r) => r.usd === null).map((r) => r.model),
  clientUsd: clientCost.size ? [...clientCost.values()].reduce((s, x) => s + x, 0) : null,
  sessions: clientCost.size,
  prompts, promptChars,
  elapsedMs: times.length ? Math.max(...times) - Math.min(...times) : 0,
  activeMs: active,
  testMs: spans.reduce((s, x) => s + (x.end - x.start), 0),
}, null, 2));
