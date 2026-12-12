// The lease owner lives outside the workload's session. An instrument may create its own group
// inside that session, so closing the leader's pipes is insufficient evidence of cleanup.
// macOS's ps prints 0 as the session of every process, so there the workload is the leader's group plus
// every descendant of one of its processes, by parent pid. A descendant that leaves the leader's group and
// outlives its parent is out of reach there (matching that 0 once signaled every group on the Mac).
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';

const GRACE_MS = 1_000;
const DARWIN = process.platform === 'darwin';

/**
 * The process groups of the workload `leader` leads, from ps rows `[pid, pgid, sid | ppid, stat]` (ppid on darwin).
 * Throws when they would reach the owner `self`, or group 0 or 1: then the listing cannot isolate the workload.
 */
export function workloadGroups(rows, { leader, darwin, self }) {
  const live = rows.filter(([, , , state]) => !state.startsWith('Z'));
  const session = String(leader);
  const members = new Set(live.filter(([pid, group, sid]) =>
    Number(group) === leader || Number(pid) === leader || (!darwin && sid === session)).map(([pid]) => pid));
  for (let grew = darwin; grew;) {
    grew = false;
    for (const [pid, , parent] of live) {
      if (!members.has(pid) && members.has(parent)) {
        members.add(pid);
        grew = true;
      }
    }
  }
  const groups = new Set(live.filter(([pid]) => members.has(pid)).map(([, group]) => Number(group)));
  const own = rows.find(([pid]) => Number(pid) === self);
  if (!own || members.has(own[0]) || groups.has(Number(own[1])) || [...groups].some((group) => group <= 1)
    || (!darwin && own[2] === session)) {
    throw new Error(`the processes of sweep workload ${leader} cannot be told apart from its owner ${self}`);
  }
  return groups;
}

function processGroups(leader) {
  const ps = spawnSync('ps', ['-axo', `pid=,pgid=,${DARWIN ? 'ppid' : 'sid'}=,stat=`], {
    encoding: 'utf8', timeout: GRACE_MS, killSignal: 'SIGKILL',
  });
  const diagnostic = ps.stderr?.trim();
  if (ps.status !== 0 || diagnostic) {
    const reason = ps.error?.message ?? (diagnostic || `ps exited ${ps.status}`);
    throw new Error(`cannot inspect sweep processes: ${reason}`);
  }
  const rows = ps.stdout.trim().split('\n').map((line) => /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/.exec(line.trim())?.slice(1));
  if (rows.some((row) => !row) || !rows.some(([pid]) => Number(pid) === process.pid)) {
    throw new Error('incomplete sweep process listing');
  }
  return workloadGroups(rows, { leader, darwin: DARWIN, self: process.pid });
}

function signalGroup(group, signal) {
  try {
    process.kill(-group, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

async function inspectProcessGroups(leader) {
  let logged = false;
  for (;;) {
    try {
      return processGroups(leader);
    } catch (error) {
      // The owner must keep renewing both leases until inspection can prove it is safe to release them.
      if (!logged) console.error(`sweep process inspection failed; retrying: ${error.message}`);
      logged = true;
      await pause(40);
    }
  }
}

async function drain(leader) {
  const forceAt = Date.now() + GRACE_MS;
  const failedGroups = new Set();
  for (;;) {
    const groups = await inspectProcessGroups(leader);
    if (!groups.size) return;
    const signal = Date.now() >= forceAt ? 'SIGKILL' : 'SIGTERM';
    for (const group of groups) {
      try {
        signalGroup(group, signal);
      } catch (error) {
        if (!failedGroups.has(group)) console.error(`sweep process signal failed; retrying: ${error.message}`);
        failedGroups.add(group);
      }
    }
    await pause(40);
  }
}

/** Resolves only after all live processes of the workload have stopped, even on a closed pipe. */
export async function runSweepProcess(command, { cwd, env, signal }) {
  signal.throwIfAborted();
  const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let error;
  child.stdout.on('data', (data) => { stdout = (stdout + data).slice(-1_048_576); });
  child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000); });
  child.on('error', (err) => { error = err.message; });
  const closed = new Promise((resolve) => child.once('close', (status, sig) => {
    resolve({ status: status ?? 1, stdout, stderr: error ?? (stderr || sig) });
  }));
  let draining;
  const stop = () => { if (child.pid) draining ??= drain(child.pid); };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const result = await closed;
    stop();
    await draining;
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
