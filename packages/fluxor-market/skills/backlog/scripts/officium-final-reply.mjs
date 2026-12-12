#!/usr/bin/env node
// The final-reply poster (card://JAVA-2306), the autoloop's `finalReply.command` on Officium. A provider whose model
// cannot carry a long review in its own tool call leaves its final reply in a file; the supervisor runs this once the
// run has ended, and the reply becomes the card's ONE comment, then the card moves.
//
// Contract (argv in, ONE JSON line out):
//   officium-final-reply.mjs <KEY> <reply-file> <stream-file> <exit-code> <killed 0|1> <commentsAtLaunch>
//     -> {"outcome": <word>, "commentId"?, "sha256"?, "moved"?, "error"?}
//   officium-final-reply.mjs --count <KEY>  ->  {"comments": <n>}   (asked before a flagged launch)
// outcome: empty-reply | failed-turn | killed | over-cap | model-posted (nothing posted, nothing moved) |
//   post-failed | readback-mismatch (the move is never made) | "posted, no move" | "posted, moved" | "posted, move refused".
// Exit 0 on any decision; exit 1 on an I/O failure, with the reason on stderr. A refused post, mismatch or move is
// reported, never retried. The reply is model output, data: only the move block's status, role, reviewReturn and
// qualityScorecard reach `cards.move`.
// Token: OFFICIUM_MCP_TOKEN, else the first line of OFFICIUM_MCP_TOKEN_FILE (default ~/.config/officium/mcp-token): an
// MCP bearer, as the board's MCP takes (the heartbeat token does not open cards.comment). Never in argv or output.
// Project id and API: as officium-next-run.mjs reads them; MCP endpoint: `mcpUrl` of the backlog config.
import { isMainModule } from './cli-entry.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CAP, decide, moveFields, outcomeOf, parseMoveBlock, strip } from './final-reply-decide.mjs';
import { officiumApi, readConfig, UUID } from './officium-summons.mjs';

/** 4 bytes a character at the cap, and a little more: a larger file is over the cap without being read. */
const MAX_BYTES = CAP * 4 + 4096;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function readToken(env) {
  const direct = (env.OFFICIUM_MCP_TOKEN ?? '').replace(/\s/g, '');
  if (direct) return direct;
  try {
    const file = env.OFFICIUM_MCP_TOKEN_FILE || join(homedir(), '.config', 'officium', 'mcp-token');
    return readFileSync(file, 'utf8').split(/\r?\n/)[0].replace(/\s/g, '') || null;
  } catch {
    return null;
  }
}

/** A one-shot MCP client over HTTP: `tool(operation, params)` answers the parsed result, and throws on an I/O failure. */
function mcpClient({ url, token, fetchImpl }) {
  let session;
  let id = 0;
  const rpc = async (method, params) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`the board answered ${res.status}`);
    session ??= res.headers.get('mcp-session-id') ?? undefined;
    const text = await res.text();
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop();
    return JSON.parse(data ?? text);
  };
  return {
    init: () => rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'officium-final-reply', version: '1' } }),
    async tool(operation, params) {
      const r = await rpc('tools/call', { name: 'query', arguments: { operation, params } });
      const body = r.result?.content?.[0]?.text;
      if (!body) throw new Error(`no result for ${operation}`);
      return JSON.parse(body);
    },
  };
}

const events = (file) =>
  (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []).filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });

/** The reply's text, null when the file is missing, or `false` when it is larger than the bound (over the cap, unread). */
function readReply(file) {
  if (!existsSync(file)) return null;
  return statSync(file).size > MAX_BYTES ? false : readFileSync(file, 'utf8');
}

const errorOf = (r) => (r?.error ? (typeof r.error === 'string' ? r.error : JSON.stringify(r.error)).slice(0, 300) : null);

/** Posts, reads back, and moves: the line to print once the reply is decided to be posted. */
async function postAndMove({ board, projectId, key, text, comments }) {
  const posted = await board.tool('cards.comment', { projectId, cardId: key, text });
  if (errorOf(posted) || !posted.id) return { outcome: 'post-failed', error: errorOf(posted) ?? 'the board returned no comment id' };
  const back = (await comments(key)).find((c) => c.id === posted.id);
  const sha = sha256(strip(text));
  if (!back || sha256(back.text) !== sha) return { outcome: 'readback-mismatch', commentId: posted.id, sha256: sha };
  const move = parseMoveBlock(text);
  if (!move) return { outcome: 'posted, no move', commentId: posted.id, sha256: sha };
  const card = await board.tool('cards.get', { projectId, key });
  const moved = await board.tool('cards.move', { projectId, cardId: key, expectedVersion: card.version, position: 0, ...moveFields(move) });
  const refused = errorOf(moved);
  return { outcome: refused ? 'posted, move refused' : 'posted, moved', commentId: posted.id, sha256: sha, moved: !refused, ...(refused ? { error: refused } : {}) };
}

/** Runs once and returns `{ok, line}`, or `{ok: false, reason}` on an I/O failure. */
export async function run({ argv = [], env = process.env, fetchImpl = fetch } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  const config = readConfig(env);
  const projectId = config?.project?.id;
  if (!UUID.test(projectId ?? '')) return fail('no project id in the backlog config');
  const token = readToken(env);
  if (!token) return fail('no MCP token (OFFICIUM_MCP_TOKEN or ~/.config/officium/mcp-token)');
  const url = env.OFFICIUM_MCP_URL || config?.mcpUrl || `${officiumApi(env, config)}/officium/mcp`;
  const board = mcpClient({ url, token, fetchImpl });
  const comments = async (key) => (await board.tool('cards.get', { projectId, key, view: 'full' })).comments ?? [];
  try {
    await board.init();
    if (argv[0] === '--count') return { ok: true, line: { comments: (await comments(argv[1])).length } };
    const [key, replyFile, streamFile, exit, killed, pre] = argv;
    const text = readReply(replyFile);
    const outcome = outcomeOf({ events: events(streamFile), exitCode: Number(exit), killed: killed === '1' });
    const now = (await comments(key)).length;
    const decision = text === false ? { post: false, reason: 'over-cap' } : decide({ outcome, text, pre: Number(pre), now });
    if (!decision.post) return { ok: true, line: { outcome: decision.reason } };
    return { ok: true, line: await postAndMove({ board, projectId, key, text, comments }) };
  } catch (e) {
    return fail(String(e.message ?? e).slice(0, 200));
  }
}

if (isMainModule(import.meta)) {
  const { ok, line, reason } = await run({ argv: process.argv.slice(2) });
  if (line) console.log(JSON.stringify(line));
  if (!ok) {
    console.error(reason);
    process.exitCode = 1;
  }
}
