// The Run sweep button: when the tracker's order carries a `sweep` request, the supervisor itself
// (no session, no model) runs the project's `remoteSwitch.sweepCommand` on that branch and tells the tracker on the
// NEXT beat: `running` when the run starts (the tracker claims the request), `failed` with the reason when it ends
// badly. A run that ends well reports nothing: the sweep's own record completes the request. One run at a time.

export const ACCEPTS = 'systema.sweep';
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REASON = 500;
const DOMAIN_VERDICTS = new Set(['REGRESSED', 'IMPROVED', 'UNCHANGED', 'NOT_MEASURED']);

/** Whether this loop can run a requested sweep: a command is configured. */
export const sweepEnabled = (config) => Boolean(config.remoteSwitch?.sweepCommand);

/** A request from the tracker, or null when it is not one this machine may run (shape, branch, id). */
export function parseSweep(v) {
  if (!v || typeof v !== 'object' || !UUID.test(v.requestId ?? '')) return null;
  const branch = v.branch;
  if (typeof branch !== 'string' || !BRANCH.test(branch) || branch.includes('..') || branch.endsWith('/')) return null;
  return { requestId: v.requestId, branch };
}

const flight = { running: false, id: null, report: null };

/** The report to carry on the next beat until the tracker acknowledges it. */
export const pendingReport = () => flight.report;

export function acknowledgeReport(report) {
  // A timeout may replace the running report while its heartbeat is in flight.
  if (flight.report === report) flight.report = null;
}

const failure = (r) => (r.error ?? 'the sweep command failed').toString().trim().slice(0, MAX_REASON);

/** The limit a sweep runs under, in minutes: `remoteSwitch.sweepTimeoutMinutes`, 1 to 55, default 50 (the server fails a RUNNING request at 60). */
export const sweepLimitMinutes = (config) => Math.min(55, Math.max(1, Math.floor(Number(config.remoteSwitch?.sweepTimeoutMinutes ?? 50)) || 1));

/** A sweep that exited 0 is a success only when its last line is a verdict: `{failed}`, `{skipped}` and silence are failures. */
export function parseSweepResult(stdout) {
  const last = String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
  let v = null;
  try {
    v = last ? JSON.parse(last) : null;
  } catch { /* garbage is the same failure as nothing */ }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'the sweep printed no result' };
  if ('failed' in v) return { error: v.failed || 'the sweep reported a failure' };
  if ('skipped' in v) return { error: `skipped: ${v.skipped || 'no reason reported'}` };
  const domains = v.verdict?.domains;
  const valid = Array.isArray(domains) && domains.every((domain) =>
    typeof domain?.domain === 'string' && domain.domain.length > 0 && DOMAIN_VERDICTS.has(domain.verdict));
  return valid ? { ok: true } : { error: 'the sweep printed no result' };
}

/** Starts the requested sweep when none is in flight and this request was not started already. Returns whether it started. */
export function stepSweep(ctx, sweep, deps) {
  if (!sweep || !sweepEnabled(ctx.config) || flight.running ||
      flight.report?.state === 'failed' || flight.id === sweep.requestId) return false;
  flight.running = true;
  flight.id = sweep.requestId;
  flight.report = { requestId: sweep.requestId, state: 'running' };
  deps.log(`sweep ${sweep.requestId}: running on ${sweep.branch}`);
  const minutes = sweepLimitMinutes(ctx.config);
  const startedAt = Date.now();
  const abort = new AbortController();
  let ended = false;
  const finish = (r) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    const result = r.error ? r : parseSweepResult(r.stdout);
    if (result.error) {
      flight.report = { requestId: sweep.requestId, state: 'failed', reason: failure(result) };
      deps.log(`sweep ${sweep.requestId}: failed (${flight.report.reason})`);
    }
  };
  const timer = setTimeout(() => {
    const wait = deps.sweepQueueWaitSeconds?.(sweep.requestId, startedAt) ?? 0;
    abort.abort();
    finish({ error: `the sweep passed its ${minutes}-minute limit (remoteSwitch.sweepTimeoutMinutes) after ${wait} s waiting for a run-queue token` });
  }, minutes * 60_000);
  const options = { signal: abort.signal, deadline: startedAt + minutes * 60_000 };
  deps.runSweep(deps.sweepLine(sweep), { AUTOLOOP_SWEEP_REQUEST: sweep.requestId }, options)
    .then(finish, (e) => finish({ error: String(e) }))
    .finally(() => { flight.running = false; });
  return true;
}
