// The environments this machine cannot offer right now, for the pick: the project's `preflight.command` (run with
// `--json`) answers `{blocked: [{suite, reasons}], devApi}`, and the supervisor asks it at most every
// `envCheckMinutes`. The names it yields go to the pick as `AUTOLOOP_ENV_DOWN`, so a review that needs what is down is
// not handed out. A check that fails, times out or prints something else yields nothing: a broken check never starves
// the loop. Pure but for the injected `run` (the supervisor's `runLiaison`), so it is tested without a process.

/** Minutes between two preflight runs when the config names none. */
export const DEFAULT_ENV_CHECK_MINUTES = 10;

/** A preflight that has not answered by then answers nothing. */
export const ENV_CHECK_TIMEOUT_MS = 60_000;

/** The names that are down in one `--json` answer: each blocked suite, and `dev-api` when it says the dev API is not up. */
export function parseEnvDown(stdout) {
  let answer;
  try {
    answer = JSON.parse(String(stdout ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '');
  } catch {
    return [];
  }
  const names = (Array.isArray(answer?.blocked) ? answer.blocked : []).map((b) => b?.suite).filter((s) => typeof s === 'string' && s);
  if (answer?.devApi === false) names.push('dev-api');
  return [...new Set(names)];
}

/**
 * The environments down at `now`. `cache` is one mutable object the caller keeps between picks: the last answer is
 * reused until `envCheckMinutes` have passed, and a check still running is awaited, never started twice.
 * `run(command)` resolves `{stdout}` or `{error}`.
 */
export async function envDown(cache, { config, now, run, timeoutMs = ENV_CHECK_TIMEOUT_MS }) {
  const command = config?.preflight?.command;
  if (!command) return [];
  const minutes = Number(config.envCheckMinutes) > 0 ? Number(config.envCheckMinutes) : DEFAULT_ENV_CHECK_MINUTES;
  if (cache.pending) return cache.pending;
  if (cache.at !== undefined && now - cache.at < minutes * 60_000) return cache.down;
  const line = /(^|\s)--json(\s|$)/.test(command) ? command : `${command} --json`;
  cache.pending = (async () => {
    let timer;
    const answer = await Promise.race([
      Promise.resolve().then(() => run(line)).catch((e) => ({ error: String(e) })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ error: 'timed out' }), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    cache.down = answer?.error ? [] : parseEnvDown(answer?.stdout);
    cache.at = now;
    cache.pending = null;
    return cache.down;
  })();
  return cache.pending;
}
