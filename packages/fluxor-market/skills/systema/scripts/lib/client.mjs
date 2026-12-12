// A small Officium client for the Systema REST twin: the machine's heartbeat token, the project from the
// backlog config. With no token or no project the caller degrades (exit 0, a line), it never fails a loop.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_API = 'https://javadaba.com/api';

/** `{ token, projectId, apiUrl }`, or `{ reason }` when this machine cannot reach Officium. */
export function credential({ env = process.env, root = process.cwd(), home = homedir() } = {}) {
  const file = env.OFFICIUM_HEARTBEAT_TOKEN_FILE ?? join(home, '.config', 'officium', 'heartbeat-token');
  const token = (env.OFFICIUM_HEARTBEAT_TOKEN ?? (existsSync(file) ? readFileSync(file, 'utf8') : '')).trim();
  if (!token) return { reason: 'no Officium token on this machine (Connect an agent in Officium)' };
  let config = {};
  try {
    config = JSON.parse(readFileSync(join(root, '.harness', 'config', 'backlog.json'), 'utf8'));
  } catch {
    // no backlog config
  }
  const projectId = config?.project?.id;
  if (!projectId) return { reason: 'no project in .harness/config/backlog.json' };
  const url = env.OFFICIUM_API_URL ?? config.apiUrl ?? DEFAULT_API;
  return { token, projectId, apiUrl: /^https?:\/\/[^\s'"\\]+$/.test(url) ? url.replace(/\/+$/, '') : DEFAULT_API };
}

/** `call(method, path, body)` against `/officium/v1/projects/{id}/systema`; throws with the server's words on a non-2xx. */
export function systemaClient({ token, projectId, apiUrl }, fetchImpl = fetch, deadline) {
  const base = `${apiUrl}/officium/v1/projects/${projectId}/systema`;
  return async (method, path, body) => {
    const send = async () => {
      const remaining = deadline === undefined ? 120_000 : deadline - Date.now();
      if (remaining <= 0) throw new Error('sweep deadline reached before posting');
      return fetchImpl(base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(remaining, 120_000)))),
      });
    };
    // A sweep sits idle for the length of its coverage run, so the pooled socket may have been closed by the server: one retry on a network error.
    const res = await send().catch(send).catch((err) => {
      throw new Error(`${method} ${path}: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`, { cause: err });
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Officium answered ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
}
