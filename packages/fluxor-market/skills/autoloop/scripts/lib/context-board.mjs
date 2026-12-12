// The read-only context board: what a Codex worker may read of the backlog without widening its own scope.
//
// Every call goes through the app-server's own authenticated MCP client (see context-board-rpc.mjs), so the board
// sees exactly what that session may. Only the operations in READ_OPERATIONS can be called, `discover` aside; a
// write (the names in officium-write-operations.json) or anything unlisted is refused BEFORE it is sent.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BoardError, openSession, toolResult } from './context-board-rpc.mjs';

export { BoardError };

export const READ_OPERATIONS = Object.freeze([
  'cards.get', 'cards.needsHuman', 'cards.next', 'cards.working', 'cards.resumable', 'cards.search',
  'cards.unit', 'cards.priorFailures', 'docs.get', 'docs.list', 'docs.search', 'sprints.list',
]);
const WRITE_OPERATIONS = new Set(JSON.parse(readFileSync(new URL('./officium-write-operations.json', import.meta.url), 'utf8')));
export const DEFAULT_TIMEOUT_MS = 20_000;
export const PAGE_ITEMS = 25;
export const FULL_CHUNK_CHARS = 12_000;
const PLAN_TEXT_CHARS = 4_000;
const MAX_BLOCKERS = 20;

const asList = (value) => (Array.isArray(value) ? value : []);
const sha = (value) => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex').slice(0, 16);

/** JSON with sorted keys, so a digest does not move when the server reorders fields. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The project from `.harness/config/backlog.json`, searching up from `cwd`. */
export function readBacklogConfig(cwd) {
  let dir = resolve(cwd);
  for (;;) {
    const file = join(dir, '.harness', 'config', 'backlog.json');
    if (existsSync(file)) {
      let config;
      try {
        config = JSON.parse(readFileSync(file, 'utf8'));
      } catch (cause) {
        throw new BoardError(`${file} is not valid JSON`, { code: 'usage', cause });
      }
      const server = config.mcpServer ?? 'officium';
      if (!/^[A-Za-z0-9_-]+$/.test(server)) throw new BoardError('backlog.json mcpServer is not a plain server name', { code: 'usage' });
      return { server, projectId: config.project?.id ?? null };
    }
    const parent = dirname(dir);
    if (parent === dir) throw new BoardError('no .harness/config/backlog.json above the working directory', { code: 'usage' });
    dir = parent;
  }
}

/**
 * The board over one session. `open` is injectable for tests; the default spawns the real app-server.
 * Resolves `{ board, close }`; `board` has `discover(filter?)`, `query(operation, params)` and `skills()`.
 * The project always comes from backlog.json: a caller cannot widen it.
 */
export async function openBoard({ cwd = process.cwd(), timeoutMs = DEFAULT_TIMEOUT_MS, open = openSession, env = process.env } = {}) {
  const { server, projectId } = readBacklogConfig(cwd);
  const session = await open({ cwd, projectId, deadline: Date.now() + timeoutMs, env });
  const call = async (tool, args) =>
    toolResult(await session.request('mcpServer/tool/call', { threadId: session.threadId, server, tool, arguments: args }));
  const board = {
    server,
    projectId,
    discover: (filter) => call('discover', filter ? { filter } : {}),
    async query(operation, params = {}) {
      if (WRITE_OPERATIONS.has(operation) || !READ_OPERATIONS.includes(operation)) {
        throw new BoardError(`${operation} is not a read-only board operation`, { code: 'denied' });
      }
      return call('query', { operation, params: { ...params, ...(projectId ? { projectId } : {}) } });
    },
    async skills() {
      // The app-server attaches plugin skills asynchronously. Reading its catalog first waits for that discovery.
      // Older clients have no plugin/list. Their own skills/list is still authoritative for the checkout.
      try { await session.request('plugin/list', { cwds: [cwd], forceRefetch: false }); }
      catch { /* use the installed client's available skills */ }
      const answer = await session.request('skills/list', { cwds: [cwd], forceReload: true });
      return projectSkills(answer);
    },
  };
  return { board, close: () => session.close() };
}

/** Name, manifest path and enabled flag of every skill of a `skills/list` answer. */
export function projectSkills(answer) {
  const rows = [];
  for (const entry of answer?.data ?? []) {
    for (const skill of entry.skills ?? []) rows.push({ name: skill.name, path: skill.path, enabled: skill.enabled === true, scope: skill.scope });
    for (const error of entry.errors ?? []) rows.push({ error: error.message, path: error.path });
  }
  return rows;
}

// ---- discover: index, search, schema --------------------------------------------------------------------------

/** The operations of a `discover` answer: `{operations: [{mode, key, summary, ...}]}`. */
export function operationsOf(discovered) {
  return asList(discovered?.operations).filter((op) => op && typeof op.key === 'string');
}

/** Compact index: sorted families -> sorted suffixes; a key without a dot is its own family with no suffixes. */
export function indexOf(discovered) {
  const families = new Map();
  for (const { key } of operationsOf(discovered)) {
    const dot = key.indexOf('.');
    const family = dot < 0 ? key : key.slice(0, dot);
    if (!families.has(family)) families.set(family, []);
    if (dot >= 0) families.get(family).push(key.slice(dot + 1));
  }
  return Object.fromEntries([...families.keys()].sort().map((f) => [f, families.get(f).sort()]));
}

/** Operations whose key or summary contain every word of `intent`, best (key hits) first. */
export function searchOf(discovered, intent) {
  const words = String(intent).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) throw new BoardError('search needs an intent', { code: 'usage' });
  return operationsOf(discovered)
    .map((op) => {
      const key = op.key.toLowerCase();
      const all = `${key} ${String(op.summary ?? '').toLowerCase()}`;
      return { op, ok: words.every((w) => all.includes(w)), score: words.filter((w) => key.includes(w)).length };
    })
    .filter((hit) => hit.ok)
    .sort((a, b) => b.score - a.score || a.op.key.localeCompare(b.op.key))
    .slice(0, 15)
    .map(({ op }) => ({ mode: op.mode, key: op.key, summary: op.summary }));
}

/** The exact native entry of one operation, from an answer to `discover({filter: key})`, untouched. */
export function schemaOf(discovered, key) {
  const found = operationsOf(discovered).find((op) => op.key === key);
  if (!found) throw new BoardError(`discover lists no operation named ${key}`, { code: 'usage' });
  return found;
}

// ---- remediation: a port of the server's RemediationPlan.resolve ----------------------------------------------

const LABEL = /^\s*(?:[-*]\s+)?\**Remediation plan\**:\**.*$/m;
const RULES_LABEL = /^\s*(?:[-*]\s+)?\**Rules checked\**:\**.*$/m;
const FINDINGS_LABEL = /^\s*(?:[-*]\s+)?\**Findings\**:\**.*$/m;
const SEPARATOR = /^:?-{2,}:?$/;
const clean = (cell) => cell.replace(/[*`]/g, '').trim();

function tableLines(textOf, label) {
  const found = label.exec(textOf);
  if (!found) return [];
  const lines = textOf.slice(found.index + found[0].length).split(/\r?\n/);
  let from = 0;
  while (from < lines.length && !lines[from].trim()) from++;
  const out = [];
  for (let i = from; i < lines.length && lines[i].trim().startsWith('|'); i++) out.push(lines[i]);
  return out;
}

function cellsOf(line, raw) {
  const stripped = line.trim();
  const parts = stripped.split('|');
  const out = [];
  for (let i = 1; i < parts.length - (stripped.endsWith('|') ? 1 : 0); i++) out.push(raw ? parts[i].trim() : clean(parts[i]));
  return out;
}

const dataRows = (lines, headerFirst) =>
  lines.map((line) => cellsOf(line, false)).filter((cells) => cells.length && clean(cells[0]).toLowerCase() !== headerFirst && !cells.every((c) => SEPARATOR.test(c)));

function findingIds(textOf) {
  const ids = new Set();
  for (const cells of dataRows(tableLines(textOf, FINDINGS_LABEL), 'id')) {
    if (/^f\d+$/i.test(clean(cells[0]))) ids.add(clean(cells[0]).toUpperCase());
  }
  return [...ids];
}

export const hasFindings = (textOf) => findingIds(textOf ?? '').length > 0;

function planRows(textOf) {
  const rows = [];
  for (const line of tableLines(textOf ?? '', LABEL)) {
    const cells = cellsOf(line, true);
    const finding = cells.length ? clean(cells[0]) : '';
    if (cells.length < 4 || !finding || finding.toLowerCase() === 'finding' || cells.every((c) => SEPARATOR.test(c))) continue;
    if (cells.slice(1, 4).some((c) => !clean(c))) continue;
    const check = cells[3].length > 1 && cells[3].startsWith('`') && cells[3].endsWith('`') ? cells[3].slice(1, -1).trim() : cells[3];
    rows.push({ finding, fix: cells[1], test: cells[2], check });
  }
  return rows;
}

export const hasPlan = (textOf) => planRows(textOf).length > 0;

const coveredIds = (row) => [...new Set(row.finding.split(/[,;/&\s]+/).filter(Boolean).map((id) => id.toUpperCase()))];

function addRows(byId, textOf, via) {
  for (const row of planRows(textOf)) for (const id of coveredIds(row)) byId.set(id, { ...row, finding: id, ...(via ? { via } : {}) });
}

function supplement(review, summary) {
  if (review == null) return summary;
  if (summary == null) return review;
  const seen = new Set(findingIds(review));
  const added = [];
  for (const line of tableLines(summary, FINDINGS_LABEL)) {
    const data = dataRows([line], 'id');
    if (data.length && !seen.has(data[0][0].toUpperCase())) {
      seen.add(data[0][0].toUpperCase());
      added.push(line);
    }
  }
  if (!added.length) return review;
  const label = FINDINGS_LABEL.exec(review);
  const table = tableLines(review, FINDINGS_LABEL);
  if (!label || !table.length) {
    return `${review}\n\nFindings:\n| id | severity | class | where | finding | confidence |\n| --- | --- | --- | --- | --- | --- |\n${added.join('\n')}`;
  }
  let end = label.index + label[0].length;
  for (const line of table) end = review.indexOf(line, end) + line.length;
  return `${review.slice(0, end)}\n${added.join('\n')}${review.slice(end)}`;
}

const time = (value) => Date.parse(value) || 0;

/** `RemediationPlan.resolve(window, summary)`: the authoritative review text and the plan rows, in findings order. */
export function resolveRemediation(window, summary = null) {
  let checked = null;
  let findings = null;
  let last = null;
  const byId = new Map();
  for (const comment of [...window].sort((a, b) => time(a.createdAt) - time(b.createdAt))) {
    const body = comment.text;
    if (body == null) continue;
    last = body;
    if (RULES_LABEL.test(body)) checked = body;
    if (hasFindings(body)) findings = body;
    addRows(byId, body);
  }
  let review = checked ?? findings ?? last;
  if (summary) {
    review = checked == null && hasFindings(summary.text) ? summary.text : supplement(review, summary.text);
    addRows(byId, summary.text);
  }
  const ids = review == null ? [] : findingIds(review);
  return { findings: review, ids, byId, plan: ids.length ? ids.filter((id) => byId.has(id)).map((id) => byId.get(id)) : [...byId.values()] };
}

/** The comments tied to `comment` by thread links: its ancestors, its descendants, and whoever cites its id. */
function linkedComments(thread, comment) {
  const byId = new Map(thread.map((c) => [c.id, c]));
  const linked = new Map();
  for (let up = byId.get(comment.parentId); up && !linked.has(up.id) && up.id !== comment.id; up = byId.get(up.parentId)) linked.set(up.id, up);
  let grew = true;
  const family = new Set([comment.id, ...linked.keys()]);
  while (grew) {
    grew = false;
    for (const c of thread) {
      if (!family.has(c.id) && family.has(c.parentId)) {
        family.add(c.id);
        linked.set(c.id, c);
        grew = true;
      }
    }
  }
  for (const c of thread) if (c.id !== comment.id && typeof c.text === 'string' && c.text.includes(String(comment.id))) linked.set(c.id, c);
  return [...linked.values()].sort((a, b) => time(a.createdAt) - time(b.createdAt));
}

/** A comment as written: id, author, times, parent and exact text. */
const exact = (c) => ({ id: c.id, author: c.author, createdAt: c.createdAt, updatedAt: c.updatedAt, parentId: c.parentId, text: c.text });

function remediation(thread, sendBack, from) {
  const window = thread.filter((c) => c.id !== sendBack.id && time(c.createdAt) > from && time(c.createdAt) <= time(sendBack.createdAt));
  const resolved = resolveRemediation(window, sendBack);
  const sources = window.filter((c) => hasPlan(c.text) || hasFindings(c.text));
  // A plan row posted outside the window (a reply, a follow-up that cites the send-back) still answers its finding.
  const open = resolved.ids.filter((id) => !resolved.byId.has(id));
  if (open.length) {
    const inWindow = new Set(window.map((c) => c.id));
    for (const c of linkedComments(thread, sendBack)) {
      if (inWindow.has(c.id) || !hasPlan(c.text)) continue;
      const found = new Map();
      addRows(found, c.text, `linked:${c.id}`);
      const fills = open.filter((id) => found.has(id) && !resolved.byId.has(id));
      for (const id of fills) resolved.byId.set(id, found.get(id));
      if (fills.length) sources.push(c);
    }
  }
  const plan = resolved.ids.length ? resolved.ids.filter((id) => resolved.byId.has(id)).map((id) => resolved.byId.get(id)) : [...resolved.byId.values()];
  const missing = resolved.ids.filter((id) => !resolved.byId.has(id));
  return {
    findings: resolved.findings,
    findingIds: resolved.ids,
    plan,
    ...(missing.length ? { missingPlanRows: missing } : {}),
    sources: [...new Map(sources.map((c) => [c.id, c])).values()].sort((a, b) => time(a.createdAt) - time(b.createdAt)).map(exact),
  };
}

// ---- cards.get: views ------------------------------------------------------------------------------------------

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : canonical(value));

/**
 * Every send-back, found by the link its entry holds to its comment (`commentId`), never by position: the exact
 * comment, its review exit, and the remediation resolved as the server resolves it. What cannot be found is
 * declared in `missing`, never invented. The rest of the thread stays out; `exact` names the full read.
 */
export function reviewView(card) {
  const thread = asList(card.comments);
  const returns = asList(card.reviewReturns);
  const outcomes = asList(card.reviewOutcomes);
  const sendBacks = returns.map((entry, i) => {
    const comment = thread.find((c) => c.id === entry.commentId);
    const from = i === 0 ? -Infinity : time(returns[i - 1].at);
    const row = {
      id: entry.id, at: entry.at, by: entry.by, role: entry.role, from: entry.from, to: entry.to, reasons: entry.reasons, severity: entry.severity,
      sendBackComment: comment ? exact(comment) : null,
      review: outcomes.find((o) => o.reviewReturnId === entry.id) ?? null,
      remediation: comment ? remediation(thread, comment, from) : null,
    };
    if (!comment) row.missing = [`comment ${entry.commentId ?? '(no commentId)'}`];
    return row;
  });
  const last = returns.length ? time(returns[returns.length - 1].at) : Infinity;
  return {
    view: 'review',
    key: card.key,
    status: card.status,
    version: card.version,
    reviewRework: card.reviewRework,
    sendBacks,
    outcomes: outcomes.filter((o) => o.reviewReturnId == null),
    laterComments: thread.filter((c) => time(c.createdAt) > last).length,
    exact: { operation: 'cards.get', params: { keyOrId: card.key, view: 'full' } },
  };
}

const clip = (value, max) => {
  const s = text(value);
  return s.length > max ? { text: s.slice(0, max), truncated: true, chars: s.length } : s;
};

export function planView(card) {
  return {
    key: card.key,
    title: card.title,
    status: card.status,
    version: card.version,
    description: clip(card.description, PLAN_TEXT_CHARS),
    actionPlan: clip(card.actionPlan, PLAN_TEXT_CHARS),
    criteria: card.criteria ?? card.acceptanceCriteria,
    blocked: card.blocked, blockedBy: card.blockedBy, workflowProblems: card.workflowProblems,
    checkpointProgress: card.checkpointProgress, reviewRework: card.reviewRework,
    more: `context-board card ${card.key} full`,
  };
}

const CHANGE_KINDS = ['comments', 'reviewReturns', 'reviewOutcomes', 'activities', 'timeEntries', 'attachments'];

function receiptsOf(card) {
  const all = [];
  for (const kind of CHANGE_KINDS) {
    asList(card[kind]).forEach((item, i) => all.push({ kind, id: item?.id ?? i + 1, version: item?.version ?? null, at: item?.createdAt ?? item?.at ?? null, digest: sha(item) }));
  }
  return all;
}

/** Where a worker's immutable snapshots live: its own scope (worker env + working directory), outside the tree. */
export function snapshotFile(card, cwd, env = process.env) {
  const scope = sha([realpathSync(resolve(cwd)), env.AUTOLOOP_WORKER ?? env.AUTOLOOP_SLOT, env.AUTOLOOP_RUN_ROLE, card.projectId].join('\0'));
  const root = env.AUTOLOOP_CONTEXT_DIR || join(tmpdir(), 'autoloop-context-board');
  return join(root, scope, `${String(card.key).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

/**
 * A receipt per change of the card, activities included, paged by `cursor`. The card digest covers everything the
 * card shows (comments and review included), so a new comment on the same version moves it. With `snapshot`, the
 * first call stores an immutable snapshot (never overwritten) and later calls report the delta against it.
 */
export function changesView(card, cursor = 0, { snapshot = null } = {}) {
  const all = receiptsOf(card);
  const from = Math.max(0, Number(cursor) || 0);
  const page = all.slice(from, from + PAGE_ITEMS);
  const next = from + PAGE_ITEMS < all.length ? from + PAGE_ITEMS : null;
  const view = { key: card.key, version: card.version, digest: sha(card), total: all.length, receipts: page, ...(next === null ? {} : { nextCursor: next }) };
  if (!snapshot) return view;
  const fields = Object.fromEntries(Object.keys(card).filter(k => !CHANGE_KINDS.includes(k)).map(k => [k, sha(card[k])]));
  if (!existsSync(snapshot)) {
    mkdirSync(dirname(snapshot), { recursive: true, mode: 0o700 });
    const temporary = `${snapshot}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: card.version, digest: view.digest, fields, receipts: all }), { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temporary, snapshot);
      return { ...view, snapshot: 'created' };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally { unlinkSync(temporary); }
  }
  const base = JSON.parse(readFileSync(snapshot, 'utf8'));
  const id = r => `${r.kind}:${r.id}`;
  const was = new Map(base.receipts.map(r => [id(r), r.digest]));
  const now = new Set(all.map(id));
  const differences = [];
  for (const row of all) {
    if (!was.has(id(row))) differences.push(['added', row]);
    else if (was.get(id(row)) !== row.digest) differences.push(['changed', row]);
  }
  for (const row of base.receipts) {
    if (!now.has(id(row))) differences.push(['removed', { kind: row.kind, id: row.id }]);
  }
  const since = { version: base.version, sameCard: base.digest === view.digest,
    fields: base.fields ? [...new Set([...Object.keys(fields), ...Object.keys(base.fields)])].filter(k => fields[k] !== base.fields[k]) : null,
    total: differences.length, added: [], changed: [], removed: [] };
  for (const [type, row] of differences.slice(from, from + PAGE_ITEMS)) since[type].push(row);
  return { key: card.key, version: card.version, digest: view.digest, since,
    ...(from + PAGE_ITEMS < differences.length ? { nextCursor: from + PAGE_ITEMS } : {}) };
}

/** The whole card, in chunks of FULL_CHUNK_CHARS; `cursor` is the offset of the next chunk. */
export function fullView(card, cursor = 0) {
  const body = JSON.stringify(card, null, 1);
  const from = Math.max(0, Number(cursor) || 0);
  const end = Math.min(body.length, from + FULL_CHUNK_CHARS);
  return { key: card.key, chars: body.length, digest: sha(body), chunk: body.slice(from, end), ...(end < body.length ? { nextCursor: end } : {}) };
}

/** Writes the whole card to `file`, only under `cwd`, never over a file; answers the reference. */
export function fullToFile(card, file, cwd) {
  const root = realpathSync(resolve(cwd));
  const target = resolve(root, file);
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new BoardError('the file must stay under the working directory', { code: 'denied' });
  if (existsSync(target)) throw new BoardError(`${rel} already exists`, { code: 'denied' });
  const body = JSON.stringify(card, null, 1);
  writeFileSync(target, body, { flag: 'wx', mode: 0o600 });
  return { key: card.key, file: rel, bytes: Buffer.byteLength(body), digest: sha(body) };
}

async function readCard(board, key, view) {
  const card = await board.query('cards.get', { keyOrId: key, view });
  if (!card || typeof card !== 'object' || !card.key) throw new BoardError(`cards.get answered no card for ${key}`, { code: 'tool' });
  return card;
}

export const getCard = (board, key) => readCard(board, key, 'full');

// ---- readiness -------------------------------------------------------------------------------------------------

// Only `done` finishes a blocker: a refused or rejected blocker keeps blocking (ADR 0030).
const DONE = new Set(['done', 'completed']);
const TERMINAL = new Set(['done', 'completed', 'rejected']);
const CLOSED_REQUEST = new Set(['answered', 'resolved', 'closed', 'cancelled', 'canceled', 'withdrawn', 'done']);
const keyOf = (blocker) => (typeof blocker === 'string' ? blocker : blocker?.key);
const lower = (value) => String(value ?? '').toLowerCase();

/**
 * Whether a card can be worked now, from the server's own truth, on short reads: `card.blocked` and each blocker's
 * real status, the open request (`cards.needsHuman`) by its status, the human executor, a finished card.
 * `ready` is true, false, or null when the connector or transport could not say: never a guess either way.
 */
export async function readiness(board, key) {
  const answer = (ready, state, reasons, card = {}) => ({ key, ready, state, phase: card.phase ?? null, status: card.status ?? null, version: card.version ?? null, reasons });
  try {
    const reviewKey = key.endsWith('@review');
    const card = reviewKey ? await board.query('cards.unit', { key }) : await readCard(board, key, 'short');
    if (reviewKey && card?.key !== key) {
      throw new BoardError(`cards.unit answered no matching unit for ${key}`, { code: 'tool' });
    }
    if (TERMINAL.has(lower(card.status))) return answer(false, 'finished', [`status ${card.status}`], card);
    if (lower(card.executor) === 'human') return answer(false, 'human-owned', ['executor is human'], card);
    const epic = card.category === 'epic';
    const unit = reviewKey ? card : epic ? await board.query('cards.unit', { key }) : null;
    if (epic && unit?.key !== card.key) throw new BoardError(`cards.unit answered no matching unit for ${key}`, { code: 'tool' });
    const sweep = unit?.sweep;
    let phaseCard = card;
    if (sweep) {
      const review = sweep.phase === 'review' && sweep.checkpoints?.some(checkpoint => checkpoint.status === 'review');
      const next = !reviewKey && sweep.phase === 'action' && sweep.checkpoints?.find(checkpoint => checkpoint.key === sweep.next);
      if (!review && !next) return answer(false, 'no-sweep-work', ['no actionable sweep'], card);
      phaseCard = { ...card, phase: sweep.phase, status: review ? 'review' : next.status };
    } else if (reviewKey || (epic && ['todo', 'doing', 'review'].includes(card.status))) {
      return answer(false, 'no-sweep-work', ['no actionable sweep'], card);
    }
    const reasons = [];
    const listed = sweep ? [] : asList(card.blockedBy);
    for (const blocker of listed.slice(0, MAX_BLOCKERS)) {
      const bKey = keyOf(blocker);
      let status = typeof blocker === 'object' ? blocker.status : undefined;
      if (!status && bKey) status = (await readCard(board, bKey, 'short')).status;
      if (!DONE.has(lower(status))) reasons.push(`blocked by ${bKey} (${status ?? 'unknown'})`);
    }
    if (listed.length > MAX_BLOCKERS) reasons.push(`more than ${MAX_BLOCKERS} blockers`);
    if (!sweep && !reasons.length && card.blocked === true) reasons.push('card.blocked');
    if (reasons.length) return answer(false, 'blocked', reasons, card);
    const lane = await board.query('cards.needsHuman', {});
    const requestKey = reviewKey ? key.slice(0, -'@review'.length) : card.key;
    const waiting = asList(Array.isArray(lane) ? lane : lane?.cards ?? lane?.items).filter((row) => row.key === requestKey && row.request && !CLOSED_REQUEST.has(lower(row.request.status)));
    if (waiting.length) return answer(false, 'waiting-human', waiting.map((row) => `open request ${text(row.request.id ?? row.request.status ?? row.request).slice(0, 80)} (${row.request.status ?? 'open'})`), phaseCard);
    return answer(true, 'ready', [], phaseCard);
  } catch (error) {
    if (error instanceof BoardError && error.code === 'denied') throw error;
    return answer(null, 'indeterminate', [`${error.code ?? 'error'}: ${String(error.message).slice(0, 200)}`]);
  }
}
