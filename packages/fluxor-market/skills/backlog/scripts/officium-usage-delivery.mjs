// A failed Stop can be the last one in a thread. Keep only the cumulative report, never the
// credential or the transcript. The server ledger rejects duplicate and out-of-order sequences.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const hash = text => createHash('sha256').update(text).digest('hex');
const transient = code => code === 408 || code === 429 || code >= 500;

export async function deliverUsage(env, url, token, project, report) {
  const root = env.OFFICIUM_USAGE_DIR || join(homedir(), '.cache', 'officium', 'pending-usage');
  const dir = join(root, hash(JSON.stringify([url, project, token])));
  const file = name => join(dir, name);
  const post = body => fetch(url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body, signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  const body = JSON.stringify(report);
  const name = hash(report.session) + '-' + report.seq + '.json';
  let response;
  try {
    response = await post(body);
    if (!response.ok) throw new Error('Usage report HTTP ' + response.status);
  } catch (error) {
    if (!response || transient(response.status)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = file(randomUUID() + '.tmp');
      writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file(name));
    }
    throw error;
  }
  let pending;
  try {
    pending = readdirSync(dir).filter(n => /^[a-f0-9]{64}-\d+\.json$/.test(n));
  } catch (error) {
    if (error.code === 'ENOENT') return response;
    throw error;
  }
  let attempted = 0;
  for (const n of pending) {
    if (n.startsWith(hash(report.session) + '-') && Number(n.slice(65, -5)) <= report.seq) {
      rmSync(file(n), { force: true });
    } else if (attempted++ < 2) {
      let buffered;
      try { buffered = readFileSync(file(n), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      const result = await post(buffered);
      if (!result.ok) throw new Error('Pending usage HTTP ' + result.status);
      rmSync(file(n), { force: true });
    }
  }
  return response;
}
