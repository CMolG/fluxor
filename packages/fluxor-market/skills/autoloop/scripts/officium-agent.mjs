#!/usr/bin/env node
// One process per Officium read. The authenticated connector stays in the caller's project. Only a
// bounded data projection enters a fresh Luna turn in a separate empty directory. Neither inherits a chat.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBoard, READ_OPERATIONS } from './lib/context-board.mjs';
import { summarize as defaultSummary } from './lib/officium-agent-summary.mjs';
import { recordAgentUsage } from './lib/officium-agent-usage.mjs';

const obj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const short = (s, n) => s.length <= n ? s : s.slice(0, n - 1) + '…';
const shrink = (v, n) => {
  if (typeof v === 'string') return v.length <= n ? v : { excerpt: short(v, n), truncated: true };
  const json = JSON.stringify(v);
  return json.length <= n ? v : { excerpt: short(json, n), truncated: true };
};
const latest = (list, date) => Array.isArray(list) ? list.reduce((best, row) =>
  row && (!best || String(row[date] ?? '') > String(best[date] ?? '')) ? row : best, null) : null;

// Exact references accompany a group summary. Full timelines and any rows beyond the first six stay in the receipt.
function progressFacts(doc) {
  const rows = doc.items.slice(0, 6).map(row => {
    const outcome = latest(row.reviewOutcomes, 'at');
    const returned = latest(row.reviewReturns, 'at');
    const handoff = doc.view === 'handoff' ? { version: row.version, phase: row.phase, humanEditPending: row.humanEditPending,
      capabilityBlocked: row.capabilityBlocked, openRequests: Array.isArray(row.openRequests) ? row.openRequests.map(r => r?.id).slice(0, 6) : null,
      openRequestCount: row.openRequests?.length ?? null, runConfigAuthority: row.runConfigAuthority } : {};
    return { key: row.key, status: row.status, runState: row.runState, blocked: row.blocked, ...handoff,
      outcomes: row.reviewOutcomes?.length ?? null, returns: row.reviewReturns?.length ?? null,
      latestOutcome: outcome && { id: outcome.id, at: outcome.at, verdict: outcome.verdict, reviewReturnId: outcome.reviewReturnId },
      latestReturn: returned && { id: returned.id, at: returned.at, severity: returned.severity, commentId: returned.commentId } };
  });
  return { rows, omittedRows: doc.items.length - rows.length, nextCursor: doc.nextCursor ?? null };
}

// Keep citations even if summarization fails. Untrusted prose stays short and the receipt holds every row.
function planningFacts(doc) {
  const evidence = row => {
    const keys = ['card', 'type', 'version', 'defectId', 'correctiveKey', 'correctiveStatus', 'correctiveVersion', 'at', 'quote'];
    const facts = Object.fromEntries(keys.filter(k => row?.[k] != null).map(k => [k, shrink(row[k], k === 'quote' ? 160 : 48)]));
    for (const k of ['reasons', 'ruleViolations', 'paths']) if (row?.[k]?.length) facts[k] = shrink(row[k], 120);
    return facts;
  };
  // Keep the link even when only a few full findings fit. A correction's check can supersede the original plan.
  const history = Array.isArray(doc.knowledge) ? doc.knowledge : [];
  const links = [...doc.items, ...history].filter(row => row?.correctiveKey && row.card);
  const byOrigin = new Map(), fixes = new Set();
  for (const { card, correctiveKey } of links.slice(0, 8)) {
    if (!byOrigin.has(card)) byOrigin.set(card, []);
    byOrigin.get(card).push(correctiveKey);
    fixes.add(correctiveKey);
  }
  const facts = { card: doc.card };
  if (links.length) facts.corrections = Object.fromEntries(byOrigin);
  if (links.length > 8) facts.omittedCorrections = links.length - 8;
  if (Array.isArray(doc.knowledge)) {
    const priority = row => Number(row?.type === 'guard' && fixes.has(row.card));
    facts.knowledge = [...history].sort((a, b) => priority(b) - priority(a)).slice(0, 2).map(evidence);
    facts.omittedKnowledge = Math.max(0, history.length - 2);
    facts.knowledgeTruncated = doc.knowledgeTruncated;
  }
  facts.findings = doc.items.slice(0, 3).map(evidence);
  facts.omittedFindings = Math.max(0, doc.items.length - 3);
  facts.truncated = doc.truncated;
  facts.recurring = doc.recurring.slice(0, 2).map(row => shrink(row, 280));
  facts.omittedPatterns = Math.max(0, doc.recurring.length - 2);
  return facts;
}

function factsOf(doc) {
  if (Array.isArray(doc)) return { count: doc.length };
  if (!obj(doc)) return {};
  if (doc.card && Array.isArray(doc.recurring) && Array.isArray(doc.items)) return planningFacts(doc);
  if (['progress', 'handoff'].includes(doc.view) && Array.isArray(doc.items)) return progressFacts(doc);
  const facts = {};
  for (const key of ['id', 'key', 'name', 'title', 'status', 'phase', 'version', 'runState', 'blocked', 'total', 'nextCursor'])
    if (Object.hasOwn(doc, key) && doc[key] !== null) facts[key] = shrink(doc[key], 120);
  for (const k of ['items', 'operations', 'comments', 'reviewReturns', 'reviewOutcomes'])
    if (Array.isArray(doc[k])) facts[k + 'Count'] = doc[k].length;
  const comment = latest(doc.comments, 'createdAt');
  if (comment?.id) facts.latestCommentId = comment.id;
  const returned = latest(doc.reviewReturns, 'at');
  if (returned) facts.latestReturn = Object.fromEntries(['id', 'commentId', 'severity', 'at'].filter(k => returned[k] != null).map(k => [k, shrink(returned[k], 120)]));
  return facts;
}

function lookup(doc, ptr) {
  let node = doc;
  for (const key of ptr.slice(1).split('/').map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (node == null || typeof node !== 'object' || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

function project(doc, fields, question) {
  const facts = factsOf(doc), selected = {}, missingFields = [];
  for (const ptr of fields) {
    const value = lookup(doc, ptr);
    if (value === undefined) missingFields.push(ptr);
    else selected[ptr] = shrink(value, 160);
  }
  const comment = latest(doc?.comments, 'createdAt');
  const items = Array.isArray(doc) ? doc : doc?.items ?? doc?.operations;
  const sample = Array.isArray(items) ? items.slice(0, 6).map(row => {
    const facts = factsOf(row);
    return Object.keys(facts).length ? facts : shrink(row, 175);
  }) : undefined;
  const detail = fields.length || facts.findings || (['progress', 'handoff'].includes(doc?.view) && Array.isArray(doc.items)) ? undefined : {
    recentComment: typeof comment?.text === 'string' ? short(comment.text, 500) : undefined,
    text: shrink(doc?.summary ?? doc?.content ?? doc?.body ?? doc?.description ?? doc?.text ?? sample ?? doc, 1200),
  };
  const json = JSON.stringify({ question, facts, fields: selected, missingFields, detail });
  const bytes = Buffer.from(json);
  const source = bytes.length <= 4800 ? json : bytes.subarray(0, 4750).toString('utf8') + '\n[Excerpt. Full response in the original receipt.]';
  return { facts, fields: selected, missingFields, source };
}

function validate({ operation, params = {}, question = '', fields = [] }) {
  if (operation !== 'discover' && !READ_OPERATIONS.includes(operation))
    throw new Error('Operation not sent. Use one fresh native Haiku or Luna agent with the exact native call and the caller’s permissions.');
  if (!obj(params) || typeof question !== 'string' || question.length > 360 || !Array.isArray(fields) || fields.length > 4 ||
    fields.some(p => typeof p !== 'string' || !p.startsWith('/') || p.length > 96 || /~(?![01])/.test(p)))
    throw new Error('Supply an object of params, a question of up to 360 characters and up to four JSON pointers.');
  if (operation === 'discover' && (Object.keys(params).some(k => k !== 'filter') || (params.filter !== undefined && typeof params.filter !== 'string')))
    throw new Error('Discovery accepts only its optional string filter.');
  return { operation, params, question, fields };
}

export async function runAgent(request, { open = openBoard, summarize = defaultSummary, scratch = tmpdir(), cwd = process.cwd() } = {}) {
  const { operation, params, question, fields } = validate(request);
  const folder = mkdtempSync(join(scratch, 'officium-read-'));
  const original = join(folder, 'original.json');
  let doc;
  try {
    const { board, close } = await open({ cwd });
    try {
      if (params.projectId !== undefined && params.projectId !== board.projectId) throw new Error('Operation not sent: different project.');
      doc = operation === 'discover' ? await board.discover(params.filter) : await board.query(operation, params);
    } finally { close(); }
    writeFileSync(original, JSON.stringify(doc), { flag: 'wx', mode: 0o400 });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return summarizeOriginal(original, doc, fields, question, summarize);
}

async function summarizeOriginal(original, doc, fields, question, summarize) {
  const input = project(doc, fields, question || 'What does this response establish?');
  const { source, ...facts } = input;
  const result = { status: 'read', ...facts, original };
  // An exact projection needs only the already authorized receipt. Do not book a model turn.
  if (fields.length && !question.trim()) return { ...result, agent: { status: 'not-requested' } };
  let isolated;
  try {
    isolated = mkdtempSync(join(tmpdir(), 'officium-summary-'));
    const summary = await summarize(source, isolated);
    result.summary = short(summary.text.trim(), 480);
    result.agent = { model: 'gpt-6-luna', status: 'completed', usage: summary.usage };
  } catch {
    result.agent = { model: 'gpt-6-luna', status: 'unavailable' };
  } finally { if (isolated) rmSync(isolated, { recursive: true, force: true }); }
  try { recordAgentUsage(original, result.agent); }
  catch { result.usageRecording = 'unavailable'; }
  return result;
}

// An explicit local receipt read never reissues the connector call, even if the previous model failed.
export function readReceipt({ original, fields = [], question = '' }, summarize = defaultSummary) {
  validate({ operation: 'cards.get', fields, question });
  const file = realpathSync(original);
  if (basename(file) !== 'original.json' || !basename(dirname(file)).startsWith('officium-read-') ||
      realpathSync(dirname(dirname(file))) !== realpathSync(tmpdir()))
    throw new Error('Expected an Officium lookup receipt in the local temporary directory.');
  return summarizeOriginal(file, JSON.parse(readFileSync(file, 'utf8')), fields, question, summarize);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const request = JSON.parse(readFileSync(0, 'utf8'));
    const result = process.argv[2] === '--from-receipt' ? await readReceipt(request) : await runAgent(request);
    console.log(JSON.stringify(result));
    if (result.agent.status === 'unavailable') process.exitCode = 3;
  } catch (error) {
    console.error(short(String(error.message), 360)); process.exitCode = 1;
  }
}
