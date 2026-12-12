// One watcher cycle: probe, step the ladder, perform its actions through the runner, log everything.
// All effects are injected (`exec`, `fetchFn`, `sleep`, `log`, files), so the whole cycle runs in a test
// with a fake clock and a stub `wsl.exe` that never returns.
import { step } from './ladder.mjs';
import { collect } from './probes.mjs';
import { message, postFault, toastScript } from './notify.mjs';
import { build, load, save } from './snapshot.mjs';
import { dockerInfoCmd } from './runner.mjs';
import { stopLoop as proveStop, stopped } from './stop.mjs';
import { discover, knownOthers, loopCmdOf, sameRoot, startArgs } from './loops.mjs';
const script = (cfg, mode) => ({
  exe: 'wsl.exe',
  args: ['-d', cfg.distro, ...(mode !== 'snapshot' ? ['-u', 'root'] : []), '--', 'bash', `${cfg.repo}/ops/local-dev/after-wsl-restart.sh`, mode],
});

/** Performs one rung and says whether it worked. */
export async function perform(rung, { cfg, exec, sleep, snapshot, retry = false, kind = 'wsl-hung', platform = process.platform, stalled = null, loop = null, out = {} }) {
  const t = cfg.timeouts ?? {};
  const dockerUp = async () => {
    const up = async () => (await exec(dockerInfoCmd(cfg, platform), t.docker ?? 15_000)).code === 0;
    if (await up()) return true;
    if (dockerInfoCmd(cfg, platform).exe === 'wsl.exe') {
      // the engine lives in WSL: the script starts its service as root, and Docker Desktop is never launched
      await exec(script(cfg, 'docker-up'), t.dockerWait ?? 180_000);
      return up();
    }
    if (!cfg.dockerDesktop) return false;
    await exec({ exe: cfg.dockerDesktop, args: [] }, 5_000); // Docker Desktop detaches: the wait below proves it
    for (let waited = 0; waited < (t.dockerWait ?? 180_000); waited += 10_000) {
      await sleep(10_000);
      if (await up()) return true;
    }
    return false;
  };
  // `o` is another project's loop from the snapshot; without it, the watcher's own loop
  // a refused or failing loop command (the runner throws on a refusal) is a failed step, never a crashed cycle
  const loopRun = async (cmd, ms) => {
    try {
      return await exec(cmd, ms);
    } catch {
      return { code: null };
    }
  };
  const stopLoop = (o) => proveStop({ cfg, loopRun, sleep, kind, other: o, snapshot });
  const startLoop = async (o) => {
    const l = o ?? snapshot?.loop;
    if (!l?.slots || !l.target) return true; // the loop was not running: nothing to start
    return (await loopRun(loopCmdOf(cfg, o?.cli, ...startArgs(l)), t.start ?? 60_000)).code === 0;
  };
  // another project's loop never decides this ladder: its own failure is logged by the caller, not retried here
  const restartOthers = async (list) => {
    for (const o of list) {
      await stopLoop(o);
      await startLoop(o);
    }
  };
  const others = Array.isArray(snapshot?.others) ? snapshot.others : [];
  const restoreScript = async () => (await exec(script(cfg, 'restore'), t.restore ?? 300_000)).code === 0;
  switch (rung) {
    case 'stop-loop':
      // true only when the stop is proven; the ladder moves on either way (ladder.mjs), so a hung share never blocks `wsl --shutdown`
      out.stop = await stopLoop();
      for (const o of others) await stopLoop(o);
      return stopped(out.stop);
    case 'wsl-shutdown':
      return (await exec({ exe: 'wsl.exe', args: ['--shutdown'] }, t.shutdown ?? 120_000)).code === 0;
    case 'reset-service': {
      const run = await exec({ exe: 'schtasks.exe', args: ['/Run', '/TN', cfg.resetTask] }, 30_000);
      if (run.code !== 0) return false;
      for (let waited = 0; waited < (t.resetWait ?? 180_000); waited += 10_000) {
        await sleep(10_000);
        const r = await exec({ exe: 'wsl.exe', args: ['-d', cfg.distro, '-e', '/bin/true'] }, t.wsl ?? 20_000);
        if (r.code === 0) return true;
      }
      return false;
    }
    case 'restore':
      // each kind repairs only its own part; `start` runs only after the loop was stopped
      if (kind === 'docker-down') {
        return dockerUp();
      }
      if (kind === 'dev-api-down') return restoreScript();
      if (kind === 'loop-stalled') {
        // only the loops that stalled; with no list (an older caller) it was the watcher's own
        await restartOthers(stalled?.others ?? []);
        if (stalled && !stalled.own) return true;
        await stopLoop();
        return startLoop();
      }
      await dockerUp(); // the script's own failure says whether Docker was needed
      // a failed script (one container or the dev API did not come back) never keeps the loop down: the
      // loop restarts anyway and the failure still counts for the ladder
      const stackOk = await restoreScript();
      await restartOthers(others); // every other project's loop that was running comes back too
      // a retry must not restart a loop the first attempt already brought back and that is alive
      if (loop?.running && !stalled?.own) return stackOk;
      // a second restore of one incident never stops the supervisor the first one started
      if (retry) return stackOk && (loop?.running || (await startLoop()));
      await stopLoop(); // a failed stop-loop rung may have left the supervisor alive, and `start` refuses then
      const loopOk = await startLoop();
      return stackOk && loopOk;
    case 'start-loop':
      // the ladder gave up after the watcher stopped the loop, and the machine is healthy now
      return loop?.running ? true : startLoop();
    default:
      return false;
  }
}

/**
 * `[{root, cli, status}]` of every other project's loop: the ones the probes already read, plus the ones the
 * process list shows now that nobody read yet (a loop started since the last snapshot).
 */
async function otherStatuses(ctx, snapshot, read) {
  const { cfg, exec } = ctx;
  const found = knownOthers(await discover(exec, cfg), snapshot, cfg);
  const out = [...read];
  for (const o of found) {
    if (out.some((r) => sameRoot(r.root, o.root))) continue;
    let status = null;
    try {
      const r = await exec(loopCmdOf(cfg, o.cli, 'status', '--json'), cfg.timeouts?.status ?? 30_000);
      status = r.code === 0 ? JSON.parse(r.stdout) : null;
    } catch {
      status = null;
    }
    out.push({ ...o, status });
  }
  return out;
}

/**
 * `ctx`: { cfg, exec, fetchFn, sleep, now, log, snapshotPath, platform, token }. `mem` is the daemon's
 * state between cycles: { ladder, afterRung, wslRestarted, lastSnapshotAt }.
 */
export async function cycle(mem, ctx) {
  const { cfg, exec, log } = ctx;
  const now = ctx.now();
  const snapshot = load(ctx.snapshotPath);
  const probes = await collect({ cfg, exec, fetchFn: ctx.fetchFn, now, platform: ctx.platform, snapshot });
  const stalledOthers = probes.stalled?.others ?? [];
  log({
    probe: 'cycle',
    wsl: probes.wsl,
    ...(probes.wslMs !== undefined ? { ms: probes.wslMs } : {}),
    docker: probes.docker,
    devApi: probes.devApi,
    loopStalled: probes.loopStalled,
    ...(probes.otherStatuses?.length ? { otherLoops: probes.otherStatuses.length } : {}),
    ...(stalledOthers.length ? { stalledLoops: stalledOthers.map((o) => o.root) } : {}),
  });

  const healthy = probes.wsl !== false && probes.docker !== false && !probes.loopStalled && probes.devApi !== false;
  // refreshed while healthy; an unhealthy machine only gets a first snapshot, so a first incident still has something to restore
  const due = healthy ? now - (mem.lastSnapshotAt ?? 0) >= (cfg.snapshotMinutes ?? 10) * 60_000 : !snapshot;
  if (probes.wsl !== false && !mem.ladder.incident && due && probes.wsl !== undefined) {
    const r = await exec(script(cfg, 'snapshot'), 60_000);
    const others = await otherStatuses(ctx, snapshot, probes.otherStatuses ?? []);
    save(ctx.snapshotPath, build({ status: probes.loop, scriptOutput: r.code === 0 ? r.stdout : '', now, previous: snapshot, others }));
    mem.lastSnapshotAt = now;
  }

  // a watcher that starts healthy clears the fault a previous one (or an incident it lost) left on the board:
  // `recovered` is a remove on the server, so an extra post is harmless. Only the last kind is known here; a
  // lost incident of another kind expires on its own after an hour
  if (healthy && !mem.boardCleared && !mem.ladder.incident) {
    mem.boardCleared = true;
    await postFault(
      { url: cfg.officiumUrl, projectId: cfg.projectId, machine: cfg.machine, kind: mem.lastKind ?? 'wsl-hung', phase: 'recovered', since: now },
      { fetchFn: ctx.fetchFn, token: ctx.token },
    );
    log({ boardCleared: true });
  }

  // the service reset is a rung only where the optional elevated task exists (`watch.mjs elevate`)
  // a hung WSL cannot be read, so the last pause the loop's status showed stands in for it
  if (probes.loop) mem.lastPause = probes.loop.pause ?? null;
  const result = step(mem.ladder, { ...probes, underLoad: Boolean(mem.lastPause), afterRung: mem.afterRung }, now, { ...cfg, canReset: Boolean(cfg.resetTask) });
  mem.ladder = result.state;
  mem.afterRung = undefined;
  for (const a of result.actions) {
    if (a.type === 'rung') {
      const t0 = Date.now();
      const out = {};
      const ok = await perform(a.rung, { cfg, exec, sleep: ctx.sleep, snapshot, retry: a.retry, kind: a.kind, platform: ctx.platform, stalled: probes.stalled ?? null, loop: probes.loop, out });
      mem.afterRung = { ok };
      if (a.rung === 'wsl-shutdown' || a.rung === 'reset-service') mem.wslRestarted = true;
      log({ rung: a.rung, result: ok ? 'ok' : 'failed', ms: Date.now() - t0, ...(out.stop ? { stop: out.stop } : {}) });
    } else if (a.type === 'notify') {
      const kind = mem.ladder.incident?.kind ?? mem.lastKind ?? 'fault';
      const text = message(a.phase, kind, mem.wslRestarted, { canReset: Boolean(cfg.resetTask) });
      await exec({ exe: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', toastScript(text)] }, 15_000).catch(() => null);
      log({ notify: a.phase, kind });
      if (a.phase !== 'open') mem.wslRestarted = false;
    } else if (a.type === 'board') {
      const inc = mem.ladder.incident;
      mem.lastKind = inc?.kind ?? mem.lastKind;
      // another project's stalled loop is not this project's fault: its board never hears of it
      if (a.phase === 'open') mem.foreignIncident = mem.lastKind === 'loop-stalled' && probes.stalled?.own === false;
      if (mem.foreignIncident) {
        log({ board: 'skipped', phase: a.phase, reason: 'another project\'s loop' });
        if (a.phase !== 'open' && a.phase !== 'recovering') mem.foreignIncident = false;
        continue;
      }
      await postFault(
        { url: cfg.officiumUrl, projectId: cfg.projectId, machine: cfg.machine, kind: mem.lastKind, phase: a.phase, rung: a.rung, since: a.since ?? inc?.since ?? now },
        { fetchFn: ctx.fetchFn, token: ctx.token },
      );
      log({ board: a.phase, rung: a.rung });
    }
  }
  return mem;
}

export const newMem = (initial) => ({ ladder: initial(), afterRung: undefined, wslRestarted: false, lastSnapshotAt: 0, lastKind: null });
