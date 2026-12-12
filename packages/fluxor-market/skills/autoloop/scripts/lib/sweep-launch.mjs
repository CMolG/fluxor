import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { sweepSpawn } from './liaison.mjs';
import { claimSweepJob } from './sweep-owner.mjs';

export function sweepLauncher(ctx, { launch = spawn } = {}) {
  const jobs = new Map();

  function waitSeconds(id, started) {
    const job = jobs.get(id);
    let admitted;
    if (job && existsSync(`${job}/admitted`)) admitted = Number(readFileSync(`${job}/admitted`, 'utf8'));
    return Math.max(0, Math.round(((admitted || Date.now()) - started) / 1000));
  }

  async function runSweep(command, env, { signal, deadline = Date.now() + 55 * 60_000 } = {}) {
    const id = env.AUTOLOOP_SWEEP_REQUEST;
    const dir = `${ctx.stateDir}/sweeps/${randomUUID()}`;
    const job = ctx.fs(dir);
    mkdirSync(job, { recursive: true });
    jobs.set(id, job);
    const [file, args, options] = sweepSpawn(ctx, command, {
      ...env, AUTOLOOP_SWEEP_JOB: dir, AUTOLOOP_SWEEP_DEADLINE_MS: String(deadline),
    }, process.env);
    const child = launch(file, args, options);
    let failure;
    let stderr = '';
    let sealed = false;
    let marked = false;
    let markerError = false;
    let claimError = false;
    const cancel = () => {
      // The owner enforces the same absolute deadline even if the notification cannot be written.
      if (!marked) {
        try {
          writeFileSync(`${job}/cancel`, '');
          marked = true;
        } catch (error) {
          if (!markerError) console.error(`sweep ${id}: cannot write cancel marker: ${error.message}`);
          markerError = true;
        }
      }
      // Either the owner already committed to cleanup, or this seals the launch before it can start.
      try {
        sealed ||= claimSweepJob(job, 'supervisor');
      } catch (error) {
        if (!claimError) console.error(`sweep ${id}: cannot seal the launch: ${error.message}`);
        claimError = true;
      }
    };
    child.stdout.resume();
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-300); });
    child.on('error', (error) => { failure = error.message; });
    child.on('close', (code, sig) => {
      if (code !== 0) failure ??= `sweep launcher exited ${code ?? sig}${stderr.trim() ? `: ${stderr.trim()}` : ''}`;
    });
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      while (!existsSync(`${job}/result`) && !sealed) {
        if (signal?.aborted || failure || Date.now() >= deadline) cancel();
        if (!sealed) await pause(50);
      }
      if (sealed) {
        child.kill();
        return { error: failure ?? 'the sweep launch was canceled' };
      }
      return JSON.parse(readFileSync(`${job}/result`, 'utf8'));
    } finally {
      signal?.removeEventListener('abort', cancel);
      jobs.delete(id);
      rmSync(job, { recursive: true, force: true });
    }
  }

  return { runSweep, sweepQueueWaitSeconds: waitSeconds };
}
