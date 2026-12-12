// A stop is proven, not asked: `autoloop.mjs stop` exits 0 as soon as it wrote control.json, which says nothing
// about the supervisor having read it (the stop-loop rung reported ok without the loop having stopped). `status --json` does: `stopping` is written only by the supervisor
// when its tick reads the request, and `running` is its pid being alive with a fresh heartbeat.
import { loopCmdOf } from './loops.mjs';

const STEP_MS = 10_000;

/**
 * Stops one loop (`other` is another project's snapshot entry; without it, the watcher's own) and says what happened:
 * `acknowledged` (the supervisor saw the request), `not-running`, `killed` (forced, and the pid is gone) or `not-stopped`.
 * `loopRun(cmd, ms)` never throws; `sleep` and `cfg.pidCheck` are injected.
 */
export async function stopLoop({ cfg, loopRun, sleep, kind, other, snapshot }) {
  const t = cfg.timeouts ?? {};
  const pollSeconds = cfg.pollSeconds ?? 60;
  const window = t.stopVerify ?? (2 * pollSeconds + 30) * 1000;
  const status = async () => {
    const r = await loopRun(loopCmdOf(cfg, other?.cli, 'status', '--json'), t.status ?? 30_000);
    try {
      return r.code === 0 ? JSON.parse(r.stdout) : null;
    } catch {
      return null;
    }
  };
  const r = await loopRun(loopCmdOf(cfg, other?.cli, 'stop', '--reason', `watcher: ${kind}`), t.stopLoop ?? 30_000);
  if (r.code === 0) {
    for (let waited = 0; waited <= window; waited += STEP_MS) {
      const s = await status();
      if (s?.running === false) return 'not-running';
      if (s?.stopping === true) return 'acknowledged';
      await sleep(STEP_MS);
    }
  }
  // the supervisor only, never its tree: the restore rung's own stop finds no supervisor and stops the sessions
  const pid = (other ?? snapshot?.loop)?.pid;
  if (!pid || !cfg.pidCheck?.(pid)) return 'not-stopped';
  await loopRun({ exe: 'taskkill.exe', args: ['/PID', String(pid), '/F'] }, 15_000);
  return cfg.pidCheck(pid) ? 'not-stopped' : 'killed';
}

export const stopped = (outcome) => ['acknowledged', 'killed', 'not-running'].includes(outcome);
