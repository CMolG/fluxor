import { spawn } from 'node:child_process';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinned, withToken } from './run-queue.mjs';
import { must } from './sweep-run.mjs';
import { runSweepProcess } from './sweep-process.mjs';

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function claimSweepJob(dir, who) {
  try {
    writeFileSync(join(dir, 'claim'), who, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'ENOENT') return false;
    throw error;
  }
}

export function launchSweepOwner(argv) {
  return new Promise((resolve, reject) => {
    const owner = spawn(process.execPath, argv, {
      detached: true, stdio: 'ignore', env: { ...process.env, AUTOLOOP_SWEEP_OWNER: '1' },
    });
    owner.once('error', reject);
    owner.once('close', (code) => resolve(code ?? 1));
  });
}

export async function ownSweep({ ctx, requestId, deadline, job, argv }) {
  if (job && !claimSweepJob(job, 'owner')) return { error: 'the sweep launch was canceled' };
  const cancel = new AbortController();
  const stop = () => cancel.abort(new Error('the sweep was canceled'));
  const check = () => {
    if ((job && existsSync(join(job, 'cancel'))) || Date.now() >= deadline) stop();
  };
  signals.forEach((sig) => process.on(sig, stop));
  const deadlineTimer = setTimeout(stop, Math.max(0, deadline - Date.now()));
  const watch = job && setInterval(check, 100);
  const lease = { slot: 'sweep', card: requestId, command: 'systema sweep' };
  const token = {
    cfg: ctx.config, lease, signal: cancel.signal,
    dir: ctx.fs(`${ctx.stateDir}/run-queue`),
  };
  let result;
  try {
    check();
    // The checkout has capacity one, independent of global build capacity and supervisor restarts.
    result = await withToken({ ...token, cfg: {}, dir: ctx.fs(`${ctx.stateDir}/sweep-checkout`) }, () =>
      withToken(token, async (env, cpus) => {
        check();
        cancel.signal.throwIfAborted();
        if (job) writeFileSync(join(job, 'admitted'), String(Date.now()));
        const command = [process.execPath, ...argv];
        const workload = await runSweepProcess(cpus ? pinned(command, cpus) : command, {
          cwd: ctx.fs(ctx.root), signal: cancel.signal,
          env: { ...env, AUTOLOOP_SWEEP_WORKLOAD: requestId, AUTOLOOP_SWEEP_DEADLINE_MS: String(deadline) },
        });
        return { stdout: must(workload, 'the sweep workload failed').trim().split(/\r?\n/).pop() };
      }));
  } catch (error) {
    result = { error: String(error.message ?? error) };
  } finally {
    clearInterval(watch);
    clearTimeout(deadlineTimer);
    signals.forEach((sig) => process.off(sig, stop));
  }
  if (job) {
    writeFileSync(join(job, 'result.tmp'), JSON.stringify(result));
    renameSync(join(job, 'result.tmp'), join(job, 'result'));
  }
  return result;
}
