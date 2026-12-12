// The machine's state, kept while it is healthy so a repair can put it back: the loop's slots and
// target (from `status --json`) and what the project's `after-wsl-restart.sh snapshot` reports
// (containers, the dev API's launch dir, binfmt). Every value is validated before it is stored or
// used; no token is ever part of it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const JAVA_ARG = /^(-Dquarkus\.(profile|http\.port|http\.host)=[\w.,:-]{1,100}|-X(mx|ms)\d{1,6}[mMgG])$/;
const ENV_KEYS = ['JAVADABA_FEDERATION_RELEASED_APPS', 'QUARKUS_PROFILE'];

/** Keeps only the fields the restore uses, each checked; anything else is dropped. */
export function sanitize(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const containers = (Array.isArray(o.containers) ? o.containers : []).filter((c) => typeof c === 'string' && CONTAINER.test(c));
  const api = o.devApi && typeof o.devApi === 'object' ? o.devApi : null;
  const dir = api && typeof api.dir === 'string' && /^\/home\/[^\0]{1,200}$/.test(api.dir) && !api.dir.includes('..') ? api.dir : null;
  const env = {};
  for (const k of ENV_KEYS) if (typeof api?.env?.[k] === 'string' && api.env[k].length <= 500) env[k] = api.env[k];
  const jar = typeof api?.jar === 'string' && /^\/home\/[^\0]{1,200}\.jar$/.test(api.jar) && !api.jar.includes('..') ? api.jar : null;
  const javaArgs = (Array.isArray(api?.javaArgs) ? api.javaArgs : []).filter((a) => typeof a === 'string' && JAVA_ARG.test(a));
  // only a local http URL: the probe must never be pointed at another host by the script's output
  const healthUrl = typeof api?.healthUrl === 'string' && /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}\/[\w/.-]{0,100}$/.test(api.healthUrl) ? api.healthUrl : null;
  return {
    containers,
    devApi: dir ? { dir, env, jar, javaArgs, ...(healthUrl ? { healthUrl } : {}) } : null,
    binfmt: o.binfmt === true,
  };
}

export function fromStatus(status) {
  const s = status && typeof status === 'object' ? status : {};
  // only a loop that is running has slots to put back
  const slots = s.running === true && Array.isArray(s.slots) ? s.slots.length : 0;
  return {
    pid: Number.isInteger(s.pid) ? s.pid : null,
    slots: Number.isInteger(slots) && slots > 0 && slots <= 32 ? slots : null,
    target: typeof s.target === 'string' && /^[\w./-]{1,200}$/.test(s.target) ? s.target : null,
    phases: Array.isArray(s.phases) ? s.phases.filter((p) => typeof p === 'string' && /^[\w-]{1,32}$/.test(p)) : null,
    standby: Boolean(s.standby),
  };
}

/** A loop's entry: what `status` says now, or, for one that just died (not stopped on purpose), what it ran with before. */
function loopEntry(status, previous) {
  const loop = fromStatus(status);
  // a loop that just died (not stopped on purpose) keeps the arguments it ran with, so a repair can start it again
  if (!loop.slots && previous?.slots && status && status.running === false && !status.stopping) return previous;
  return loop;
}

/**
 * `others`: `[{root, cli, status}]`, the other projects' loops on this machine. Each keeps the
 * same rule as the watcher's own loop; one with nothing to start (stopped on purpose, never running) drops out.
 */
export function build({ status, scriptOutput, now, previous = null, others = [] }) {
  let parsed = null;
  try {
    parsed = scriptOutput ? JSON.parse(scriptOutput) : null;
  } catch {
    parsed = null;
  }
  const loop = loopEntry(status, previous?.loop);
  const before = Array.isArray(previous?.others) ? previous.others : [];
  const kept = others
    .map((o) => {
      const prev = before.find((b) => b?.cli === o.cli);
      const entry = loopEntry(o.status, prev && { pid: prev.pid, slots: prev.slots, target: prev.target, phases: prev.phases, standby: prev.standby });
      return { root: o.root, cli: o.cli, ...entry };
    })
    .filter((o) => o.slots && o.target);
  return { at: now, loop, others: kept, ...sanitize(parsed) };
}

export function save(path, snap) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snap, null, 2));
}

export function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
