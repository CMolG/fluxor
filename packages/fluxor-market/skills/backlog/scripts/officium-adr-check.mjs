#!/usr/bin/env node
// The next free ADR number per folder, and any duplicate number (card://JAVA-2213). It reads the project's pages
// under `decisions.docPrefix` of the backlog config (`GET /officium/v1/projects/<id>/docs`, or a `docs.list` JSON on
// stdin) and prints ONE JSON line:
//
//   {folders: [{folder, next, width}], duplicates: [{folder, number, paths}]}
//
// Exit 0: no duplicate. 1: a duplicate. 2: it could not tell (REST failure, unknown folder). With the key absent it
// prints {"disabled": true} and exits 0, so a project without ADRs behaves as before.
//   --next <folder>   print only that folder's next number, zero-padded to its width
//   --stdin           read a docs.list JSON from stdin instead of calling REST (tests, no token)
// Archived and deleted pages keep their number: a number is never reused.
import { isMainModule } from './cli-entry.mjs';
import { readFileSync } from 'node:fs';
import { officiumApi, readConfig, readToken, UUID } from './officium-summons.mjs';

/** Pure: items from docs.list + config -> verdict (with `exit`). */
export function adrCheck({ items, config, nextFolder }) {
  const prefix = config?.decisions?.docPrefix;
  if (!prefix) return { disabled: true, exit: 0 };
  const byFolder = new Map();
  for (const { path } of items) {
    if (typeof path !== 'string' || !path.startsWith(prefix)) continue;
    const cut = path.lastIndexOf('/');
    const m = /^(\d+)(?:-|$)/.exec(path.slice(cut + 1));
    if (!m) continue;
    const folder = path.slice(0, cut);
    const rows = byFolder.get(folder) ?? [];
    rows.push({ number: Number(m[1]), width: m[1].length, path });
    byFolder.set(folder, rows);
  }
  const folders = [];
  const duplicates = [];
  for (const [folder, rows] of [...byFolder].sort(([a], [b]) => a.localeCompare(b))) {
    const width = Math.max(...rows.map((r) => r.width));
    folders.push({ folder, next: String(Math.max(...rows.map((r) => r.number)) + 1).padStart(width, '0'), width });
    const seen = new Map();
    for (const r of rows) seen.set(r.number, [...(seen.get(r.number) ?? []), r.path]);
    for (const [number, paths] of seen) if (paths.length > 1) duplicates.push({ folder, number, paths: paths.sort() });
  }
  if (nextFolder !== undefined) {
    const hit = folders.find((f) => f.folder === nextFolder.replace(/\/+$/, ''));
    return hit ? { next: hit.next, exit: 0 } : { error: `no numbered ADR under ${nextFolder}`, exit: 2 };
  }
  return { folders, duplicates, exit: duplicates.length ? 1 : 0 };
}

const itemsOf = (body) => (Array.isArray(body) ? body : body?.items ?? []);

/** Runs once and returns the verdict. Everything injectable for tests. */
export async function run({ argv = [], env = process.env, config = readConfig(env), fetchImpl = fetch, token = readToken(env), projectId = config?.project?.id, stdinText } = {}) {
  const at = argv.indexOf('--next');
  const nextFolder = at >= 0 ? argv[at + 1] ?? '' : undefined;
  if (!config?.decisions?.docPrefix) return { disabled: true, exit: 0 };
  let items;
  if (argv.includes('--stdin')) {
    try {
      items = itemsOf(JSON.parse(stdinText ?? readFileSync(0, 'utf8')));
    } catch {
      return { error: 'stdin is not a docs.list JSON', exit: 2 };
    }
  } else {
    if (!token) return { error: 'no heartbeat token on this machine', exit: 2 };
    if (!UUID.test(projectId ?? '')) return { error: 'no project id in the backlog config', exit: 2 };
    try {
      const res = await fetchImpl(`${officiumApi(env, config)}/officium/v1/projects/${projectId}/docs`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return { error: `server answered ${res.status}`, exit: 2 };
      items = itemsOf(await res.json());
    } catch {
      return { error: 'network error', exit: 2 };
    }
  }
  return adrCheck({ items, config, nextFolder });
}

if (isMainModule(import.meta)) {
  const { exit, next, error, ...out } = await run({ argv: process.argv.slice(2) });
  if (error) console.error(error);
  console.log(next !== undefined ? next : JSON.stringify(error ? { error } : out));
  process.exitCode = exit;
}
