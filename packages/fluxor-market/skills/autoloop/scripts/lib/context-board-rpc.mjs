// A minimal Codex app-server client over STDIO JSONL, for the read-only context board.
//
// It spawns the installed `codex app-server` and speaks the client side of the protocol: `initialize`, the
// `initialized` notification, `thread/start` (ephemeral, same cwd), `mcpServer/tool/call` and `skills/list`.
// It never reads or writes a credential, passes no auth or config override, starts no login and no AI turn: the
// app-server's own project-scoped, already-authenticated client does the calling, so the board can never see
// more than that session can. Every server-initiated request (an approval, an elicitation) is DECLINED: this
// helper grants nothing and answers for nobody.
import { spawn as nodeSpawn } from 'node:child_process';

export class BoardError extends Error {
  constructor(message, { code = 'error', cause } = {}) {
    super(message);
    this.name = 'BoardError';
    this.code = code; // 'timeout' | 'transport' | 'rpc' | 'tool' | 'denied' | 'usage'
    if (cause) this.cause = cause;
  }
}

/** The command that starts the app-server. `CONTEXT_BOARD_APP_SERVER_CMD` (a JSON array) is for tests only. */
export function appServerCommand(env = process.env) {
  const raw = env.CONTEXT_BOARD_APP_SERVER_CMD;
  if (raw) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length || !parsed.every((s) => typeof s === 'string')) {
      throw new BoardError('CONTEXT_BOARD_APP_SERVER_CMD must be a JSON array of strings', { code: 'usage' });
    }
    return { command: parsed[0], args: parsed.slice(1) };
  }
  return { command: 'codex', args: ['app-server'] };
}

/**
 * Opens a session: spawn, initialize, thread/start. Resolves to `{ request, call, close, threadId }`.
 * `deadline` is an absolute `Date.now()` ms: every wait in the session ends by it, then the child is stopped.
 */
export async function openSession({ cwd, deadline, spawn = nodeSpawn, env = process.env, clientVersion = '1' }) {
  const { command, args } = appServerCommand(env);
  let child;
  try {
    child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch (cause) {
    throw new BoardError(`cannot start ${command}: ${cause.message}`, { code: 'transport', cause });
  }

  let nextId = 1;
  const pending = new Map();
  let closed = false;
  let buffer = '';

  const failAll = (error) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  };
  const send = (message) => {
    if (closed || !child.stdin?.writable) throw new BoardError('app-server is not running', { code: 'transport' });
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const onLine = (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not JSON: ignore, the deadline still bounds us
    }
    if (message && message.id !== undefined && (message.result !== undefined || message.error !== undefined) && !message.method) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new BoardError(message.error.message ?? 'rpc error', { code: 'rpc' }));
      else entry.resolve(message.result);
      return;
    }
    if (message && message.method && message.id !== undefined) {
      // A server request: approvals, elicitations, token refresh. This helper declines all of them.
      try {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'declined: the read-only context board answers no server requests' } });
      } catch {
        /* the channel is gone; the deadline reports it */
      }
    }
    // Notifications are not needed.
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      onLine(line);
    }
  });
  child.on('error', (cause) => {
    closed = true;
    failAll(new BoardError(`app-server failed: ${cause.message}`, { code: 'transport', cause }));
  });
  child.on('close', () => {
    closed = true;
    failAll(new BoardError('app-server closed before answering', { code: 'transport' }));
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const left = deadline - Date.now();
      if (left <= 0) return reject(new BoardError(`timed out before ${method}`, { code: 'timeout' }));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new BoardError(`timed out waiting for ${method}`, { code: 'timeout' }));
      }, left);
      pending.set(id, { resolve, reject, timer });
      try {
        send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      child.stdin?.end();
    } catch {
      /* already gone */
    }
    try {
      child.kill(); // only the child this session spawned, by its own handle
    } catch {
      /* already gone */
    }
  };

  try {
    await request('initialize', { clientInfo: { name: 'autoloop-context-board', title: null, version: clientVersion }, capabilities: { experimentalApi: true } });
    send({ jsonrpc: '2.0', method: 'initialized' });
    const started = await request('thread/start', { cwd, ephemeral: true });
    const threadId = started?.thread?.id;
    if (!threadId) throw new BoardError('thread/start answered no thread id', { code: 'rpc' });
    return { request, close, threadId };
  } catch (error) {
    close();
    throw error;
  }
}

/** Joins the text blocks of an MCP tool result and parses them as JSON when they are JSON. */
export function toolResult(response) {
  if (response?.structuredContent !== undefined && response.structuredContent !== null) {
    if (response.isError) throw new BoardError(JSON.stringify(response.structuredContent).slice(0, 500), { code: 'tool' });
    return response.structuredContent;
  }
  const text = (response?.content ?? [])
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
  if (response?.isError) throw new BoardError(text.slice(0, 500) || 'tool error', { code: 'tool' });
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
