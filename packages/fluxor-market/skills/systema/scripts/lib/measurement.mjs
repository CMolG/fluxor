import { execFile, spawn, spawnSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { sweepBudgets } from './coverage-run.mjs';
import { mergeMutation } from './mutation.mjs';

const MINUTE = 60_000;
const inspect = promisify(execFile);
const budget = () => ({ ok: false, reason: 'budget' });

/** Keep up to five minutes for cleanup and API calls, including a positive measurement window at one minute. */
export function measurementCutoff({ deadline, started = Date.now() }) {
  return deadline - Math.min(5 * MINUTE, Math.max(0, deadline - started) / 4);
}

function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

async function groupLive(pid) {
  const { stdout, stderr } = await inspect('ps', ['-axo', 'pid=,pgid=,stat='], { timeout: 1_000, killSignal: 'SIGKILL' });
  if (stderr.trim()) throw new Error(stderr.trim());
  const rows = stdout.trim().split('\n').map((line) => /^(\d+)\s+(\d+)\s+(\S+)$/.exec(line.trim()));
  if (rows.some((row) => !row) || !rows.some(([, owner]) => Number(owner) === process.pid)) {
    throw new Error('incomplete instrument process listing');
  }
  return rows.some(([, , group, state]) => Number(group) === pid && !state.startsWith('Z'));
}

async function stopGroup(pid) {
  const until = Date.now() + 400;
  let inspectionFailed = false;
  let signalFailed = false;
  for (;;) {
    try {
      if (!await groupLive(pid)) return;
    } catch (error) {
      // An unavailable listing cannot prove the group empty, but we can still signal the owned group.
      if (!inspectionFailed) console.error(`instrument process inspection failed; retrying: ${error.message}`);
      inspectionFailed = true;
    }
    try {
      killGroup(pid, Date.now() >= until ? 'SIGKILL' : 'SIGTERM');
    } catch (error) {
      if (!signalFailed) console.error(`instrument process signal failed; retrying: ${error.message}`);
      signalFailed = true;
    }
    await pause(25);
  }
}

/**
 * When nested in a sweep, keep the instrument's separate process group in the workload's session.
 * The outer lease owner can find every such group even if Systema itself has already stopped.
 */
export async function runInstrument(argv, { cwd, cutoff, capture = false, grouped = Boolean(process.env.AUTOLOOP_SWEEP_WORKLOAD), now = Date.now } = {}) {
  const stdio = capture ? ['ignore', 'pipe', 'ignore'] : 'ignore';
  if (cutoff === undefined) {
    const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio, encoding: 'utf8', maxBuffer: 1 << 28 });
    return { ok: r.status === 0, stdout: r.stdout };
  }
  const time = Math.floor(cutoff - now());
  if (time <= 0) return budget();
  const command = grouped ? ['python3', '-c', 'import os,sys; os.setpgid(0,0); os.execvp(sys.argv[1],sys.argv[1:])', ...argv] : argv;
  const child = spawn(command[0], command.slice(1), { cwd, stdio, detached: !grouped });
  let stdout = '';
  child.stdout?.setEncoding('utf8').on('data', (data) => { stdout += data; });
  let error;
  child.on('error', (failure) => { error = failure; });
  const closed = new Promise((resolve) => child.once('close', (status) =>
    resolve({ ok: status === 0, stdout, ...(error ? { error } : {}) })));
  let timer;
  const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(budget()), time); });
  let result;
  try {
    result = await Promise.race([closed, expired]);
  } finally {
    clearTimeout(timer);
  }
  if (child.pid) {
    // At very short deadlines, the child may not have called setpgid yet.
    if (result.reason) child.kill('SIGTERM');
    await stopGroup(child.pid);
  }
  await closed;
  return result;
}

/** Orchestrates the CLI phases. Every tool invocation sees that phase's absolute cutoff. */
export async function measureSweep({ coverage, quality, mutation, tools, env, config, cutoff, onTip,
  now = Date.now, cores }) {
  const phase = (until) => ({ ...tools, run: (argv, options) => tools.run(argv, { ...options, cutoff: until }) });
  const budgets = (at) => sweepBudgets({ env, config, now: at, cores, deadlineMs: cutoff });
  const end = (at, minutes) => cutoff === undefined ? undefined : Math.min(cutoff, at + minutes * MINUTE);
  const started = now();
  const { coverageMinutes, threads } = budgets(started);
  let report = await coverage(phase(end(started, coverageMinutes)), coverageMinutes);
  if (!report) return null;
  if (quality) report = await quality(report, phase(cutoff));
  if (!mutation || !onTip) return report;
  const afterQuality = now();
  const { mutationMinutes } = budgets(afterQuality);
  const rows = await mutation(phase(end(afterQuality, mutationMinutes)), mutationMinutes, threads);
  return rows ? mergeMutation(report, rows) : report;
}
