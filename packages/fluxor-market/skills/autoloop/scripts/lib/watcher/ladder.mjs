// The recovery ladder as a pure state machine: `step(state, probes, now, cfg)` returns the next state
// and the actions the runner must perform. It never spawns, sleeps or reads a clock, so every rung is
// tested with plain objects. One rung at a time; a probe follows each rung, and the ladder stops as
// soon as WSL answers and jumps to the restore rung. A rung that fails twice latches `gave-up`.
// A `wsl --shutdown` that fails (it hangs when the WSL service itself hangs, 2026-11-14) escalates at once
// to the service reset; without that elevated task (`canReset: false`, the per-user install's default)
// the shutdown is the last rung, and the gave-up notice says how to allow the reset.
//
// probes: { wsl: bool|undefined (undefined: not applicable), docker: bool, devApi: bool|undefined,
//           loopStalled: bool, devApiWanted: bool, underLoad: bool (loop last seen paused for a heavy run) }
// actions: { type: 'rung', rung: 'stop-loop'|'wsl-shutdown'|'reset-service'|'restore'|'docker-start'
//            |'restore-docker'|'restore-api'|'start-loop' } | { type: 'notify', phase } | { type: 'board', phase, rung }

// stop-loop stays first (its result is logged, never judged: a failed stop neither retries nor latches, because a hung
// share is the case it exists for and the ladder must still reach `wsl --shutdown`), but only once a hang is confirmed: in a real hang the slots are already blocked, so
// stopping them costs nothing; the restore rung's `start` refuses while a supervisor is alive; and a session
// survives a shutdown but its in-flight WSL commands do not.
export const RUNGS = ['stop-loop', 'wsl-shutdown', 'reset-service'];
// A loaded WSL fails isolated probes all the time: on 2026-11-15, 69 of 1,093 probes failed, in runs of up to
// about 4 minutes that cleared on their own, while the real hang of 2026-11-14 lasted 28+ minutes.
// So `wsl-hung` opens on how long the probes keep failing with no answer, not on a count of cycles alone:
// `wslHungMinutes` (10, 2.5x the longest run that cleared on its own), or `wslHungMinutesUnderLoad` (20) while
// the loop was last seen paused for a heavy run (`probes.underLoad`). That pause is bounded: its lease expires.
// After an ok restore, a dev API that is still booting is waited for this long before the restore counts as failed.
const DEFAULTS = { wslFailuresToAct: 3, wslHungMinutes: 10, wslHungMinutesUnderLoad: 20, cooldownMinutes: 30, maxRungFailures: 2, devApiGraceMinutes: 5 };

export const initial = () => ({ incident: null, wslFailures: 0, wslFailingSince: null, latch: false, lastClosedAt: null });

const open = (kind, rung, now) => ({ kind, rung, rungFailures: 0, since: now, waiting: false, restoredAt: rung === 'restore' ? now : null });

/**
 * One cycle. `result` of the last action, when there was one, arrives in `probes.afterRung`:
 * { rung, ok } meaning the post-rung probe says WSL (or the thing the rung repaired) answers.
 */
export function step(state, probes, now, cfg = {}) {
  const c = { ...DEFAULTS, ...cfg };
  const rungs = c.canReset === false ? RUNGS.filter((r) => r !== 'reset-service') : RUNGS;
  const actions = [];
  let s = { ...state, incident: state.incident && { ...state.incident } };
  const healthy = probes.wsl !== false && probes.docker !== false && !probes.loopStalled && probes.devApi !== false;

  if (probes.wsl === false) {
    s.wslFailures += 1;
    s.wslFailingSince ??= now;
  } else {
    s.wslFailures = 0;
    s.wslFailingSince = null;
  }
  const hungMs = (probes.underLoad ? c.wslHungMinutesUnderLoad : c.wslHungMinutes) * 60_000;
  const wslHung = s.wslFailures >= c.wslFailuresToAct && now - s.wslFailingSince >= hungMs;

  if (healthy) {
    if (s.incident && !s.latch && s.incident.rung !== 'restore') {
      // WSL answers again: the machine's state comes back before the incident closes
      s.incident.rung = 'restore';
      s.incident.restoredAt = now;
      actions.push(board(s.incident, 'recovering'), { type: 'rung', rung: 'restore', kind: s.incident.kind });
      return { state: s, actions };
    }
    if (s.incident && !s.latch && probes.afterRung && !probes.afterRung.ok) {
      // the restore rung ran and failed: retried once, then the ladder gives up (never reported as recovered)
      const inc = s.incident;
      inc.rungFailures += 1;
      if (inc.rungFailures >= c.maxRungFailures) {
        s.latch = true;
        actions.push({ type: 'notify', phase: 'gave-up' }, board(inc, 'gave-up'));
      } else {
        s.incident.restoredAt = now;
        actions.push({ type: 'rung', rung: 'restore', kind: inc.kind, retry: true });
      }
      return { state: s, actions };
    }
    if (s.incident && !s.latch) {
      actions.push({ type: 'notify', phase: 'recovered' }, board(s.incident, 'recovered'));
      s.lastClosedAt = now;
    } else if (s.incident) {
      // a latched incident ends with the machine healthy: its board fault leaves too (it stayed on the board as
      // `gave-up` while the loop ran); lastClosedAt is left alone, the cooldown gates only new incidents
      actions.push({ type: 'notify', phase: 'recovered' }, board(s.incident, 'recovered'));
      // the watcher itself stopped the loop (stop-loop ran), so giving up must not leave it stopped
      if (s.incident.kind === 'wsl-hung') actions.push({ type: 'rung', rung: 'start-loop', kind: s.incident.kind });
    }
    return { state: { ...s, incident: null, latch: false }, actions }; // only a healthy cycle resets the latch
  }

  if (s.latch) return { state: s, actions }; // gave up: silent until a healthy cycle

  if (!s.incident) {
    const kind = probes.wsl === false ? (wslHung ? 'wsl-hung' : null) : nonWslKind(probes);
    if (!kind) return { state: s, actions };
    if (s.lastClosedAt != null && now - s.lastClosedAt < c.cooldownMinutes * 60_000) return { state: s, actions };
    s.incident = open(kind, kind === 'wsl-hung' ? RUNGS[0] : 'restore', now);
    actions.push({ type: 'notify', phase: 'open' }, board(s.incident, 'open'));
    actions.push({ type: 'rung', rung: s.incident.rung, kind });
    return { state: s, actions };
  }

  // an incident is open: judge the last rung by its probe, then move one rung
  const inc = s.incident;
  // a restore that returned ok is not undone: the only thing still down is the dev API, which takes a while to boot
  const onlyDevApi = probes.wsl !== false && probes.docker !== false && !probes.loopStalled;
  const grace = inc.rung === 'restore' && inc.restoredAt != null ? c.devApiGraceMinutes * 60_000 - (now - inc.restoredAt) : 0;
  if (onlyDevApi && grace > 0 && (probes.afterRung?.ok ?? true)) return { state: s, actions };
  let last = probes.afterRung && inc.rung === 'stop-loop' ? { ok: true } : probes.afterRung;
  if (!last && inc.rung === 'restore') last = { ok: true }; // the wait ended and the machine is still not healthy
  if (last && !last.ok && inc.rung === 'wsl-shutdown' && rungs.includes('reset-service')) {
    // retrying a hung shutdown waits on the same hung service: go to the rung that restarts it
    inc.rungFailures = 0;
    inc.rung = 'reset-service';
    actions.push(board(inc, 'recovering'), { type: 'rung', rung: inc.rung, kind: inc.kind });
    return { state: s, actions };
  }
  if (last && !last.ok) {
    inc.rungFailures += 1;
    if (inc.rungFailures >= c.maxRungFailures) {
      s.latch = true;
      actions.push({ type: 'notify', phase: 'gave-up' }, board(inc, 'gave-up'));
      return { state: s, actions };
    }
    actions.push(again(inc, now)); // second try of the same rung
    return { state: s, actions };
  }
  if (last && last.ok) {
    const answers = inc.kind === 'wsl-hung' ? probes.wsl !== false : true;
    // the rung returned ok but this cycle's probe is still unhealthy: a final rung that did not take counts
    // as a failure (two latch gave-up), so it never repeats forever
    const finalRung = inc.rung === 'restore' || (!answers && next(inc.rung, rungs) === inc.rung);
    if (finalRung) {
      inc.rungFailures += 1;
      if (inc.rungFailures >= c.maxRungFailures) {
        s.latch = true;
        actions.push({ type: 'notify', phase: 'gave-up' }, board(inc, 'gave-up'));
      } else {
        actions.push(again(inc, now));
      }
      return { state: s, actions };
    }
    inc.rungFailures = 0;
    inc.rung = answers ? 'restore' : next(inc.rung, rungs);
    actions.push(board(inc, 'recovering'), { type: 'rung', rung: inc.rung, kind: inc.kind });
    return { state: s, actions };
  }
  return { state: s, actions };
}

const board = (inc, phase) => ({ type: 'board', phase, rung: inc.rung, since: inc.since });

function next(rung, rungs = RUNGS) {
  const i = rungs.indexOf(rung);
  return rungs[Math.min(i + 1, rungs.length - 1)];
}

function nonWslKind(p) {
  if (p.docker === false) return 'docker-down';
  if (p.loopStalled) return 'loop-stalled';
  if (p.devApi === false && p.devApiWanted) return 'dev-api-down';
  return null;
}

// The same rung once more. A repeated restore is marked `retry`: the loop its first run started is not stopped again.
function again(inc, now) {
  if (inc.rung === 'restore') inc.restoredAt = now;
  return { type: 'rung', rung: inc.rung, kind: inc.kind, ...(inc.rung === 'restore' ? { retry: true } : {}) };
}
