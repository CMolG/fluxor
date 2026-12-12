// Tells the owner, once per incident phase: a Windows toast, and the board's fault line through
// `POST /autoloop/fault` with the machine's heartbeat token. The token is read here, sent as a header,
// and never put on an argv, in a log or in the snapshot. The ladder guarantees one call per phase.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TEXT = {
  open: (k) => `Autoloop watcher: ${k} detected, repairing.`,
  recovered: (k) => `Autoloop watcher: ${k} recovered.`,
  'gave-up': (k) => `Autoloop watcher gave up on ${k}. It never reboots: please look at the machine.`,
};
const TMUX_NOTE = ' Your WSL tmux sessions (production shell included) are gone: reopen them yourself.';
const RESET_NOTE = " WSL's service needs a restart, which this watcher may not do: run `watch.mjs elevate` once to allow it.";

export function message(phase, kind, wslRestarted, { canReset = true } = {}) {
  const base = TEXT[phase]?.(kind);
  if (!base) return null;
  if (phase === 'recovered' && wslRestarted) return base + TMUX_NOTE;
  return phase === 'gave-up' && kind === 'wsl-hung' && !canReset ? base + RESET_NOTE : base;
}

/** The toast script text: the message goes in as a single-quoted PowerShell literal, never as code. */
export function toastScript(text) {
  const lit = text.replace(/'/g, "''").replace(/[\r\n]+/g, ' ');
  return [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText01)',
    `$t.GetElementsByTagName('text').Item(0).AppendChild($t.CreateTextNode('${lit}')) | Out-Null`,
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('autoloop-watcher').Show([Windows.UI.Notifications.ToastNotification]::new($t))",
  ].join('; ');
}

export function heartbeatToken(env = process.env) {
  if (env.OFFICIUM_HEARTBEAT_TOKEN) return env.OFFICIUM_HEARTBEAT_TOKEN.trim();
  const file = env.OFFICIUM_HEARTBEAT_TOKEN_FILE || join(homedir(), '.config', 'officium', 'heartbeat-token');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

/** Posts one fault event; `{ ok }` only, whatever happens: the watcher never fails on its board line. */
export async function postFault({ url, projectId, machine, kind, phase, rung, since }, { fetchFn = fetch, token = heartbeatToken() } = {}) {
  if (!token || !url) return { ok: false };
  try {
    const res = await fetchFn(`${url}/officium/v1/projects/${projectId}/autoloop/fault`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ machine, kind, phase, rung, since }),
      signal: AbortSignal.timeout(10_000),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}
