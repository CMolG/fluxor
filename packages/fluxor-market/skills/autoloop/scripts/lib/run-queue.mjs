// The run queue: `autoloop.mjs queue run -- <cmd>` runs a build or a test holding one of
// `runQueue.size` machine-wide tokens, so a loop of many slots never compiles or tests on more of them at once. A
// token is a directory taken with `mkdir` (the heavy-run lease's way), with a `lease.json` its holder renews; a holder
// that dies leaves a lease that lapses within its TTL, and the next asker clears it. A run returns its token while
// available memory is below `runQueue.minFreeGb`. Its child carries AUTOLOOP_RUN_TOKEN, so a queued command
// that queues again (local-tests.mjs under detached.mjs) runs at once instead of waiting on itself.
// With `runQueue.cpus`, a held run starts under `taskset`, so every build and test of the loop shares
// one CPU set. Affinity is inherited, and Node's availableParallelism(), vitest and the JVM size themselves to it.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquire, expire, leaseStale, newLease, readLease, release, renew } from './heavy-run.mjs';
import { availableMemoryGiB } from './host-memory.mjs';

export const QUEUE_DEFAULTS = Object.freeze({ enabled: true, size: 1, ttlSeconds: 120, minFreeGb: 0, waitLogSeconds: 300, cpus: null });

export const queueConfig = (cfg) => ({ ...QUEUE_DEFAULTS, ...(cfg?.runQueue ?? {}) });

/**
 * The top `spec` cores of the inherited taskset list, or null for no cap.
 * `spec` is a core count or a percentage of the inherited list's size.
 */
export function cpuList(spec, allowed) {
  const ranges = allowed.split(',').map((range) => {
    const [first, last = first] = range.split('-').map(Number);
    return { first, last };
  });
  const total = ranges.reduce((sum, { first, last }) => sum + last - first + 1, 0);
  const pct = typeof spec === 'string' && /^\d{1,3}%$/.test(spec) ? Number(spec.slice(0, -1)) : null;
  let remaining = pct ? Math.max(1, Math.floor((total * pct) / 100)) : Number.isInteger(spec) ? spec : 0;
  if (remaining < 1 || remaining >= total) return null;
  const selected = [];
  for (const { first, last } of ranges.reverse()) {
    const start = Math.max(first, last - remaining + 1);
    selected.unshift(start === last ? String(last) : `${start}-${last}`);
    remaining -= last - start + 1;
    if (remaining === 0) break;
  }
  return selected.join(',');
}

/** Run under `taskset -c list`, preserving Node's default Unix shell for a one-string command. */
export const pinned = (command, list) =>
  ['taskset', '-c', list, ...(command.length === 1 ? ['/bin/sh', '-c', command[0]] : command)];

function inheritedCpus(env) {
  // Query through the same PATH lookup used to launch the pinned command.
  const result = spawnSync('taskset', ['-pc', String(process.pid)], { env: { ...env, LC_ALL: 'C' }, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.match(/: ([\d,-]+)\s*$/)?.[1] : null;
}

/** The CPU list a held run is pinned to on this host, or null. */
export function runCpus(q, { platform = process.platform, env = process.env, affinity = inheritedCpus } = {}) {
  if (platform !== 'linux' || !q.cpus || q.cpus === '0%') return null;
  const allowed = affinity(env);
  return allowed ? cpuList(q.cpus, allowed) : null;
}

/** A command runs through the queue only inside a loop slot, with the queue on, and not already holding a token. */
export const queues = (cfg, env) => queueConfig(cfg).enabled && Boolean(env.AUTOLOOP_SLOT) && !env.AUTOLOOP_RUN_TOKEN;

export const tokenDir = (dir, i) => join(dir, `token-${i + 1}`);

/** Takes a free token, clearing a dead holder's on the way: its index, or -1 when all are held. */
export function takeToken(dir, size, lease, now) {
  for (let i = 0; i < size; i++) {
    const at = tokenDir(dir, i);
    if (acquire(at, lease)) return i;
    if (leaseStale(at, now)) {
      expire(at, now);
      if (acquire(at, lease)) return i;
    }
  }
  return -1;
}

/** Every token's holder, for `queue status`: [{token, lease}], lease null when free. */
export const holders = (dir, size) => Array.from({ length: size }, (_, i) => ({ token: i + 1, lease: readLease(tokenDir(dir, i)) }));

/**
 * Runs `command` holding a token. `freeGb()` reads available host memory; `pin(q)` the CPU list the run
 * is pinned to, or null (`runCpus` by default). Resolves to the command's exit code; 127 when it cannot start.
 */
export async function queueRun({ dir, cfg, slot, card, command, env = process.env, freeGb, log = console.error, pin }) {
  // Older installations can finish work while upgrading the backlog skill. Only a content receipt proves a claim.
  const { worktreeEvidence } = await import('../../../backlog/scripts/officium-claims-check.mjs').catch(() => ({}));
  let evidence;
  const run = async (args, childEnv, inherit) => {
    const before = worktreeEvidence?.(process.cwd());
    const code = await spawnRun(args, childEnv, log, inherit);
    if (code === 0 && before && worktreeEvidence(process.cwd(), before.base)?.digest === before.digest) evidence = before;
    return code;
  };
  const code = queues(cfg, env)
    ? await withToken({ dir, cfg, lease: { slot, card, command: command.join(' ') }, env, freeGb, log, pin },
      (childEnv, cpus) => run(cpus ? pinned(command, cpus) : command, childEnv, true))
    : await run(command, env);
  recordRun({ dir, card, command, exit: code, evidence, env });
  return code;
}

/**
 * Appends one line to `<dir>/history.jsonl` for a finished run, which the claims check reads to
 * tell that a test a session claims green really ran for its card. The card is the given one, else AUTOLOOP_CARD,
 * else the KEY of a `wt/<KEY>` branch. Never fatal: a write that fails is ignored.
 */
export function recordRun({ dir, card, command, exit, evidence, cwd = process.cwd(), env = process.env }) {
  try {
    const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    const branch = git('symbolic-ref', '--short', 'HEAD').stdout.trim().match(/^wt\/(.+)$/)?.[1];
    const line = { at: new Date().toISOString(), card: card ?? env.AUTOLOOP_CARD ?? branch ?? null, command: command.join(' '),
      exit, evidence, head: git('rev-parse', 'HEAD').stdout.trim() };
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify(line)}\n`);
  } catch { /* the history is a record, never a reason for a run to fail */ }
}

/** The lease owner holds the token until fn settles, including child cleanup on cancellation. */
export async function withToken({ dir, cfg, lease: who, env = process.env, signal,
  freeGb = availableMemoryGiB, log = console.error, pin = runCpus, pause = sleep }, fn) {
  const q = queueConfig(cfg);
  const waitFrom = Date.now();
  let lastSaid = 0;
  const say = (text) => {
    if (Date.now() - lastSaid >= q.waitLogSeconds * 1000) {
      log(`run queue: ${text} (waiting ${Math.round((Date.now() - waitFrom) / 1000)} s)`);
      lastSaid = Date.now();
    }
  };
  for (;;) {
    signal?.throwIfAborted();
    const now = Date.now();
    const lease = newLease({ ...who, ttlSeconds: q.ttlSeconds }, now);
    const token = takeToken(dir, q.size, lease, now);
    if (token < 0) {
      const busy = holders(dir, q.size).map((h) => `slot ${h.lease?.slot ?? '-'}`).join(', ');
      say(`all ${q.size} token(s) held by ${busy}`);
      await pause(2000, undefined, { signal });
      continue;
    }
    const at = tokenDir(dir, token);
    const available = q.minFreeGb > 0 ? freeGb() : null;
    if (available !== null && available < q.minFreeGb) {
      release(at, lease); // never sit on a token while memory is short: another holder may be the one freeing it
      say(`${available.toFixed(1)} GiB available, under ${q.minFreeGb} GiB`);
      await pause(2000, undefined, { signal });
      continue;
    }
    if (Date.now() - waitFrom > 2000) log(`run queue: token ${token + 1} taken after ${Math.round((Date.now() - waitFrom) / 1000)} s`);
    return hold(at, lease, q, env, signal, log, pin, fn);
  }
}

async function hold(at, lease, q, env, signal, log, pin, fn) {
  const done = () => release(at, lease);
  process.on('exit', done);
  const timer = setInterval(() => {
    if (!renew(at, lease, Date.now())) log('run queue: the token was cleared by another asker');
  }, (q.ttlSeconds * 1000) / 4);
  try {
    signal?.throwIfAborted();
    const childEnv = { ...env, AUTOLOOP_RUN_TOKEN: String(lease.id), AUTOLOOP_RUN_SHARE: String(q.size) };
    const cpus = pin(q, { env: childEnv });
    if (cpus) log(`run queue: pinned to CPUs ${cpus}`);
    return await fn(childEnv, cpus);
  } finally {
    clearInterval(timer);
    process.removeListener('exit', done);
    done();
  }
}

function spawnRun(command, env, log, forward = false) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env, shell: command.length === 1 });
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const handlers = signals.map((sig) => () => child.kill(sig));
    if (forward) signals.forEach((sig, i) => process.on(sig, handlers[i]));
    child.on('error', (e) => log(`run queue: ${e.message}`));
    child.on('close', (code, sig) => {
      if (forward) signals.forEach((name, i) => process.off(name, handlers[i]));
      resolve(code ?? (sig ? 130 : 127));
    });
  });
}
