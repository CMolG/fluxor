// One probe cycle: each probe is a command or a request with a hard timeout, judged to a boolean.
// `undefined` means "not applicable here" (no WSL on macOS or Linux; no dev API in the snapshot).
// `exec(cmd, ms)` is the runner bound to the watcher's config; `fetchFn` is injectable for tests.

const ok = (r) => r.code === 0 && !r.timedOut;

import { dockerInfoCmd, isLoopCli, loopCliPath } from './runner.mjs';

/**
 * The loop is stalled when its state stopped being refreshed while it was not standing by or being
 * stopped: either it still claims to run, or `status` already reads it as dead (a supervisor that died
 * silently) and the snapshot says it was running with slots.
 */
export function loopStalled(status, now, staleMinutes, snapshot = null) {
  if (!status || status.standby || status.stopping) return false;
  const at = Number(status.updatedAt);
  if (!Number.isFinite(at) || now - at <= staleMinutes * 60_000) return false;
  return status.running === true || (status.running === false && Boolean(snapshot?.loop?.slots));
}

export async function collect({ cfg, exec, fetchFn = fetch, now = Date.now(), platform = process.platform, snapshot = null }) {
  const t = cfg.timeouts ?? {};
  const wslHere = platform === 'win32';
  const wslRun = wslHere ? await exec({ exe: 'wsl.exe', args: ['-d', cfg.distro, '-e', '/bin/true'] }, t.wsl ?? 20_000) : null;
  const wsl = wslRun ? ok(wslRun) : undefined;
  // a hung WSL answers nothing inside it: Docker in WSL is not a second fault then
  const docker = wsl === false && dockerInfoCmd(cfg, platform).exe === 'wsl.exe' ? undefined : ok(await exec(dockerInfoCmd(cfg, platform), t.docker ?? 15_000));
  // the health URL is the config's, else the one the project's snapshot script declares; none, no probe
  const healthUrl = cfg.devApiUrl ?? snapshot?.devApi?.healthUrl;
  const devApiWanted = Boolean(snapshot?.devApi) && Boolean(healthUrl);
  let devApi;
  if (devApiWanted) {
    try {
      const res = await fetchFn(healthUrl, { signal: AbortSignal.timeout(t.devApi ?? 5_000) });
      devApi = res.status === 200;
    } catch {
      devApi = false;
    }
  }
  let stalled = false;
  let loop = null;
  const otherStatuses = [];
  const stalledOthers = [];
  if (wsl !== false) {
    loop = await readStatus(exec, loopCliPath(cfg), t);
    stalled = loopStalled(loop, now, cfg.loopStaleMinutes ?? 10, snapshot);
    // every other project's loop the snapshot remembers: a stalled one is repaired alone
    for (const o of Array.isArray(snapshot?.others) ? snapshot.others : []) {
      if (!isLoopCli(o?.cli, cfg)) continue;
      const status = await readStatus(exec, o.cli, t);
      otherStatuses.push({ root: o.root, cli: o.cli, status });
      if (loopStalled(status, now, cfg.loopStaleMinutes ?? 10, { loop: o })) stalledOthers.push(o);
    }
  }
  return {
    wsl,
    wslMs: wslRun?.ms,
    docker,
    devApi,
    devApiWanted,
    loopStalled: stalled || stalledOthers.length > 0,
    loop,
    otherStatuses,
    stalled: { own: stalled, others: stalledOthers },
  };
}

async function readStatus(exec, cli, t) {
  try {
    const r = await exec({ exe: 'node', args: [cli, 'status', '--json'] }, t.status ?? 30_000);
    return ok(r) ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}
