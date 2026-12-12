// The isolated Officium stack of one run: its own API port, database and web app. `down` reads only stack.json.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, rmSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { createServer } from 'node:net';

const FORBIDDEN = (offset = 0) => new Set([8088, 18081 + offset, 8081 + offset]);

/** First free port at or above `from` and below 32768, never a forbidden one. */
export async function freePort(from, { forbidden = FORBIDDEN(), listen = tryListen } = {}) {
  for (let p = from; p < 32768; p++) if (!forbidden.has(p) && (await listen(p))) return p;
  throw new Error(`no free port from ${from}`);
}

const tryListen = (port) => new Promise((ok) => {
  const s = createServer();
  s.once('error', () => ok(false));
  s.listen(port, '127.0.0.1', () => s.close(() => ok(true)));
});

export const dbName = (runId) => `pg_${runId.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`;

/** Pure: the API process env, every URL on the same local port. */
export function apiEnv({ port, db, pgUrlBase }) {
  const api = `http://localhost:${port}`;
  return { JAVADABA_HTTP_PORT: String(port), JAVADABA_DB_JDBC_URL: `${pgUrlBase}/${db}`, JAVADABA_OAUTH_ISSUER: api, JAVADABA_OAUTH_RESOURCE_OFFICIUM_URL: `${api}/officium/mcp`, JAVADABA_OFFICIUM_PUBLIC_API_URL: api };
}

/** Pure: the command lines up runs, in order. */
export function plan({ runId, runDir, repo, apiPort, webPort, pgUrlBase }) {
  const db = dbName(runId);
  return {
    db,
    apiUrl: `http://localhost:${apiPort}`,
    webUrl: `http://localhost:${webPort}`,
    build: { cmd: './mvnw', args: ['-B', '-q', '-DskipTests', 'package'], cwd: `${repo}/javadaba-api` },
    createDb: ['docker', 'exec', 'javadaba-postgres', 'psql', '-U', 'postgres', '-c', `create database ${db}`],
    api: { cmd: 'java', args: ['-Dquarkus.profile=dev', '-jar', `${runDir}/api/quarkus-run.jar`], cwd: runDir, env: apiEnv({ port: apiPort, db, pgUrlBase }) },
    web: { cmd: 'npm', args: ['exec', '--', 'next', 'start', '-p', String(webPort)], cwd: `${repo}/packages/apps/officium`, env: { JAVADABA_API_PROXY_TARGET: `http://localhost:${apiPort}` } },
  };
}

async function waitFor(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not answer`);
}

function start({ cmd, args, cwd, env }, log) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
  child.unref();
  void log;
  return child.pid;
}

/** Brings the stack up and records everything in <runDir>/stack.json before returning. */
export async function up({ runId, runDir, repo, pgUrlBase = 'jdbc:postgresql://localhost:5432', slotOffset = 0 }) {
  mkdirSync(runDir, { recursive: true });
  const forbidden = FORBIDDEN(slotOffset);
  const apiPort = await freePort(20000, { forbidden });
  const webPort = await freePort(apiPort + 1, { forbidden });
  const p = plan({ runId, runDir, repo, apiPort, webPort, pgUrlBase });
  const state = { runId, runDir, db: p.db, apiPort, webPort, pids: [], folders: [`${runDir}/api`] };
  const save = () => writeFileSync(`${runDir}/stack.json`, JSON.stringify(state, null, 2));
  save();
  execFileSync(p.build.cmd, p.build.args, { cwd: p.build.cwd, stdio: 'ignore' });
  cpSync(`${repo}/javadaba-api/apps/app-api/target/quarkus-app`, `${runDir}/api`, { recursive: true });
  execFileSync(p.createDb[0], p.createDb.slice(1), { stdio: 'ignore' });
  state.pids.push(start(p.api)); save();
  state.pids.push(start(p.web)); save();
  await waitFor(`${p.apiUrl}/q/health`);
  await waitFor(p.webUrl);
  return { ...state, apiUrl: p.apiUrl, webUrl: p.webUrl };
}

const cwdOf = (pid) => { try { return readlinkSync(`/proc/${pid}/cwd`); } catch { return null; } };

/** Pure decision: which recorded pids may be killed (cwd under runDir or the web app's folder). */
export const killable = (pids, runDir, repo, cwd = cwdOf) => pids.filter((pid) => { const c = cwd(pid); return c !== null && (c.startsWith(runDir) || c.startsWith(`${repo}/packages/apps/officium`)); });

/** Tears down only what stack.json records. */
export function down({ runDir, repo, run = (c, a) => execFileSync(c, a, { stdio: 'ignore' }) }) {
  const file = `${runDir}/stack.json`;
  if (!existsSync(file)) return { killed: [], dropped: null };
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const killed = killable(s.pids, runDir, repo);
  for (const pid of killed) { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } }
  try { run('docker', ['exec', 'javadaba-postgres', 'psql', '-U', 'postgres', '-c', `drop database if exists ${s.db} with (force)`]); } catch { /* reported by the smoke's check */ }
  for (const f of s.folders) rmSync(f, { recursive: true, force: true });
  rmSync(file, { force: true });
  return { killed, dropped: s.db };
}
