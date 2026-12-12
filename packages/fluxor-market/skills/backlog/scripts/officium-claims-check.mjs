#!/usr/bin/env node
/**
 * A passing row in a loop report needs either a matching worktree receipt from the command queue or a green
 * ledger entry for the current inputs. The checkout supplies data only. Ordinary comments, failed checks and
 * reports outside the loop are unaffected. A completed epic checkpoint carries its report in the note.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const KEY = /^[A-Z][A-Z0-9]*-\d+$/;
const normalize = (command) => String(command).replace(/^[\s`]+|[\s`]+$/g, '').replace(/\s+/g, ' ');

/** The rows of the `Checks run:` table: [{command, result}]. */
export function checkRows(comment) {
  const lines = String(comment ?? '').split('\n').map((line) => line.trim());
  const start = lines.findIndex((line) => /^checks run:$/i.test(line));
  if (start < 0) return [];
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('|')) {
      if (rows.length > 0 || line) break;
      continue;
    }
    const body = line.replace(/^\||\|$/g, '');
    const cut = body.lastIndexOf('|'); // a command may hold a pipe; the result is the last cell
    if (cut < 0) continue;
    const command = normalize(body.slice(0, cut));
    const result = body.slice(cut + 1).trim();
    if (command && command.toLowerCase() !== 'command' && !/^-+$/.test(command.replace(/[\s:]/g, ''))) rows.push({ command, result });
  }
  return rows;
}

/** The suites a `local-tests.mjs --only a,b` command names, or [] for any other command. */
export function suitesOf(command) {
  const only = /^(?:node )?(?:\.\/)?(?:scripts\/)?local-tests\.mjs --only[ =]([a-z0-9][a-z0-9.,-]*)$/.exec(command)?.[1];
  return only ? only.split(',').filter(Boolean) : [];
}

/**
 * The pass rows no run or proof backs. `history` is the parsed history lines (unreadable ones are skipped);
 * `proofs` is {entries, hashes} (ledger entries, suite -> current input hash) or null.
 */
export function unprovenClaims({ comment, history = [], proofs = null, card, matchesRun }) {
  const commands = new Set(checkRows(comment).filter((row) => /^pass/i.test(row.result)).map((row) => row.command));
  const ran = new Set();
  if (KEY.test(card ?? '')) {
    for (const entry of history) {
      if (entry?.card !== card || entry.exit !== 0 || typeof entry.command !== 'string') continue;
      const command = normalize(entry.command);
      if (commands.has(command) && !ran.has(command) && matchesRun?.(entry)) ran.add(command);
    }
  }
  return checkRows(comment).filter((row) => {
    if (!/^pass/i.test(row.result) || ran.has(row.command)) return false;
    const suites = suitesOf(row.command);
    return !suites.length || !suites.every((suite) => proofs?.has(suite));
  });
}

/** Reports submitted now, or a Review transition whose stored report needs revalidation. */
export function commentCall(payload, server = 'officium') {
  const tool = String(payload?.tool_name ?? '');
  const input = payload?.tool_input ?? {};
  const direct = { [`mcp__${server}__cards_move`]: 'cards.move', [`mcp__${server}__cards_comment`]: 'cards.comment', [`mcp__${server}__cards_setCheckpoint`]: 'cards.setCheckpoint' };
  const call = tool === `mcp__${server}__query` ? input : { operation: direct[tool], params: input };
  const params = call.params ?? {};
  const text = call.operation === 'cards.comment' ? params.text
    : call.operation === 'cards.setCheckpoint' && params.state === 'completed' ? params.note : null;
  const review = call.operation === 'cards.move' && params.status === 'review';
  if (!review && typeof text !== 'string') return null;
  const id = params.cardId ?? params.cardKey ?? params.key ?? params.keyOrId;
  return { text, review, params, card: typeof id === 'string' && KEY.test(id) ? id : null, hasId: id !== undefined };
}

const git = (cwd, ...args) => spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
const gitText = (root, ...args) => {
  const result = git(root, ...args);
  if (result.status !== 0) throw new Error('Git could not read the worktree');
  return result.stdout;
};
const nulList = (output) => output.split('\0').filter(Boolean);
const oid = (value) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value ?? '');
const receiptOutput = (p) => p === '.ci/local-tests.json' || p.startsWith('.ci/proofs/');

// A working copy can be committed between the test and its report. Compare its file changes
// against the SAME base on both sides, including new files before and after they enter the index.
export function worktreeEvidence(cwd, base) {
  try {
    const root = gitText(cwd, 'rev-parse', '--show-toplevel').trimEnd();
    const head = base ?? gitText(root, 'rev-parse', '--verify', 'HEAD').trim();
    if (!oid(head)) return null;
    const tracked = nulList(gitText(root, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', head, '--'));
    const newFiles = nulList(gitText(root, 'ls-files', '--others', '--exclude-standard', '-z'));
    const hash = createHash('sha256');
    for (const path of [...new Set([...tracked, ...newFiles])].filter((p) => !receiptOutput(p)).sort()) {
      const file = join(root, path);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      const type = !stat ? 'deleted' : stat.isSymbolicLink() ? 'link' : stat.isFile() ? `file-${stat.mode & 0o111}` : null;
      if (!type) return null;
      const contents = !stat ? '' : stat.isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file);
      hash.update(JSON.stringify([path, type, createHash('sha256').update(contents).digest('hex')]) + '\n');
    }
    return { base: head, digest: hash.digest('hex') };
  } catch { return null; }
}

export function readHistory(common) {
  const file = join(common, 'autoloop/run-queue/history.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

const covered = (path, read) => {
  const [base, omit] = read.split('!');
  return (base === '.' || path === base || path.startsWith(`${base}/`)) && (!omit || !`/${path}/`.includes(`/${omit}/`));
};

// This ledger is a data format. No module, script, or package from the checked-out project runs here.
export function currentProofs(root, suites) {
  const green = new Set();
  try {
    const configPath = 'scripts/lib/attestation-inputs.json';
    const watched = JSON.parse(gitText(root, 'show', `:${configPath}`));
    if (!Array.isArray(watched) || !watched.every((p) => typeof p === 'string' && p.length)) return green;
    const watches = (path) => watched.some((p) => p.endsWith('/') ? path.startsWith(p) : path === p);
    const listing = nulList(gitText(root, 'ls-files', '--stage', '-z')).map((line) => {
      const tab = line.indexOf('\t');
      const [mode, blob, stage] = line.slice(0, tab).split(' ');
      if (!mode || stage !== '0') throw new Error('unmerged index');
      return { blob, path: line.slice(tab + 1) };
    }).filter((e) => watches(e.path)).sort((a, b) => a.path < b.path ? -1 : 1);
    const dirty = nulList(gitText(root, 'diff-files', '--no-ext-diff', '--name-only', '-z')).concat(nulList(gitText(root, 'ls-files', '--others', '--exclude-standard', '-z'))).filter(watches);
    const ledger = join(root, '.ci', 'proofs');
    for (const suite of suites) {
      if (!/^[a-z0-9][a-z0-9.-]*$/.test(suite)) continue;
      const dir = join(ledger, suite);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || realpathSync(dir) !== join(realpathSync(root), '.ci', 'proofs', suite)) continue;
      const hashes = new Map();
      let latest = null;
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue;
        let entry;
        try { entry = JSON.parse(readFileSync(join(dir, file.name), 'utf8')); } catch { continue; }
        if (entry.suite !== suite || !Array.isArray(entry.reads) || !entry.reads.includes(configPath) || !entry.reads.every((p) => typeof p === 'string') || !entry.run?.date) continue;
        const reads = [...entry.reads].sort();
        const key = JSON.stringify(reads);
        if (!hashes.has(key)) {
          const hash = createHash('sha256');
          for (const read of reads) hash.update(`reads ${read}\n`);
          for (const { path, blob } of listing) if (reads.some((r) => covered(path, r))) hash.update(`${blob} ${path}\n`);
          hashes.set(key, dirty.some((p) => reads.some((r) => covered(p, r))) ? null : hash.digest('hex'));
        }
        if (typeof entry.inputHash === 'string' && /^[a-f0-9]{64}$/.test(entry.inputHash) && hashes.get(key) === entry.inputHash && (!latest || entry.run.date > latest.run.date)) latest = entry;
      }
      if (latest?.ok === true && latest.exitCode === 0 && latest.run.verifiedInputHash === latest.inputHash) green.add(suite);
    }
  } catch { /* Projects without a compatible ledger can still prove a command with their queue. */ }
  return green;
}

/** The latest finishing report after the last send-back; later ordinary comments leave it applicable. */
export function finishingReport(card) {
  const after = Math.max(0, ...(card.reviewReturns ?? []).map((r) => Date.parse(r.at) || 0));
  return [...(card.comments ?? [])].reverse().filter((c) => (Date.parse(c.createdAt) || 0) >= after && checkRows(c.text).length)
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))[0]?.text ?? '';
}

// Like officium-final-reply: use the machine's MCP credential, never project code or a cached preflight report.
// This module remains self-contained because the approved launcher verifies its bytes before loading it.
export async function readReviewCard(params, root, env = process.env, fetchImpl = fetch) {
  let config = {};
  try { config = JSON.parse(readFileSync(env.OFFICIUM_BACKLOG_CONFIG || join(root, '.harness/config/backlog.json'), 'utf8')); } catch { /* MCP can infer the project from a key. */ }
  let token = env.OFFICIUM_MCP_TOKEN?.trim();
  if (!token) {
    try { token = readFileSync(env.OFFICIUM_MCP_TOKEN_FILE || join(homedir(), '.config/officium/mcp-token'), 'utf8').split(/\r?\n/)[0].trim(); } catch { /* Named below, never log credentials. */ }
  }
  if (!token) throw new Error('Review needs the machine MCP credential to read its finishing report.');
  const api = env.OFFICIUM_API_URL || config.apiUrl || 'https://javadaba.com/api';
  const url = env.OFFICIUM_MCP_URL || config.mcpUrl || `${api.replace(/\/+$/, '')}/officium/mcp`;
  let session;
  const rpc = async (id, method, args) => {
    const response = await fetchImpl(url, { method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session } : {}),
    }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params: args }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Could not read the finishing report: board answered ${response.status}.`);
    session ??= response.headers.get('mcp-session-id');
    const text = await response.text();
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop();
    const result = JSON.parse(data ?? text);
    if (result.error) throw new Error('Could not read the finishing report from MCP.');
    return result.result;
  };
  await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'officium-claims-check', version: '1' } });
  const result = await rpc(2, 'tools/call', { name: 'query', arguments: { operation: 'cards.get', params: {
    projectId: params.projectId ?? config.project?.id,
    keyOrId: params.cardId ?? params.cardKey ?? params.key ?? params.keyOrId, view: 'full',
  } } });
  const card = result?.structuredContent ?? JSON.parse(result?.content?.find((c) => c.type === 'text')?.text ?? 'null');
  if (result?.isError || !card?.key || !Array.isArray(card.comments)) throw new Error('Could not read the card finishing report.');
  return card;
}

export async function runHook({ readCard = readReviewCard } = {}) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
  const call = commentCall(payload);
  if (!call) return;
  if (call.review) {
    try {
      const current = await readCard(call.params, git(process.cwd(), 'rev-parse', '--show-toplevel').stdout.trim());
      call.text = finishingReport(current);
      call.card = current.key;
    } catch {
      console.error('Review refused: could not read the card finishing report. Check the machine MCP credential and board connection.');
      process.exitCode = 2;
      return;
    }
  }
  if (checkRows(call.text).every((row) => !/^pass/i.test(row.result))) return;
  const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const common = git(process.cwd(), 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (top.status !== 0 || common.status !== 0) {
    console.error('A passing report needs a readable Git worktree. Run the check from the card worktree.');
    process.exitCode = 2;
    return;
  }
  const root = top.stdout.trim();
  const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim().match(/^wt\/(.+)$/)?.[1];
  const card = call.card ?? (!call.hasId ? process.env.AUTOLOOP_CARD ?? branch : null);
  const digests = new Map();
  const matchesRun = (entry) => {
    if (!oid(entry.evidence?.base) || !entry.evidence?.digest) return false;
    const base = entry.evidence.base;
    if (!digests.has(base)) digests.set(base, worktreeEvidence(root, base)?.digest);
    return digests.get(base) === entry.evidence.digest;
  };
  const args = { comment: call.text, history: readHistory(common.stdout.trim()), card, matchesRun };
  let rows = unprovenClaims(args);
  const suites = new Set(rows.flatMap((row) => suitesOf(row.command)));
  if (suites.size) rows = unprovenClaims({ ...args, proofs: currentProofs(root, suites) });
  if (rows.length === 0) return;
  console.error(`${call.review ? 'Review' : 'Comment'} refused: ${rows.length} \`pass\` row(s) of its Checks run table have no run or proof for ${card ?? 'this card'}:`);
  for (const row of rows) console.error(`  - ${row.command} (${row.result})`);
  console.error('Fix: run each through `node <skills>/autoloop/scripts/autoloop.mjs queue run -- <command>` (or `local-tests.mjs --only <suite>` for a suite), or write the row as `not run: <reason>`.');
  process.exitCode = 2;
}

if (import.meta.url.startsWith('file:')) {
  const main = import.meta.main ?? (process.argv[1] && existsSync(process.argv[1])
    && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)));
  if (main) await runHook();
}
