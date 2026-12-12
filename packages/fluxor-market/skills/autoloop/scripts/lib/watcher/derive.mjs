// The watcher's configuration, derived from the project, so setup writes nothing by hand: the tree,
// the distro and the repository's Linux path come from the UNC path; the project, the machine and the
// Officium API from the harness's backlog and autoloop configs. The `watcher` section of autoloop.json
// only overrides. Self-contained on purpose: the installed copy runs without the rest of the skill.
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

const WSL_PATH = /^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/]([^\\/]+)(.*)$/i;
const DISTRO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const HTTP = /^https?:\/\/[^\s"'\\]+$/;

export const slugOf = (tree) => String(tree).split(/[\\/]/).filter(Boolean).pop().replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 48);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The machine name the loop reports (the autoloop config's `machineName`, as `context.mjs` reads it). */
function machineOf(setting, env, host) {
  const name = !setting || setting === 'hostname' ? env.COMPUTERNAME || host : setting.startsWith('env:') ? env[setting.slice(4)] || host : setting;
  return SAFE_NAME.test(name ?? '') ? name : null;
}

/**
 * `{ config }` for a project at `tree` seen from Windows, or `{ error }` when there is nothing to watch.
 * `read(file)` is injectable for tests; it answers parsed JSON or null.
 */
export function deriveConfig({ tree, env = process.env, host = hostname(), read = readJson }) {
  const m = WSL_PATH.exec(tree ?? '');
  if (!m || !DISTRO.test(m[1])) return { error: 'the watcher runs for a project in WSL opened from Windows; this tree is not one' };
  const harness = env.HARNESS_DIR || join(tree, '.harness');
  const backlog = read(join(harness, 'config', 'backlog.json')) ?? {};
  const autoloop = read(join(harness, 'config', 'autoloop.json')) ?? {};
  const projectId = typeof backlog.project?.id === 'string' && SAFE_NAME.test(backlog.project.id) ? backlog.project.id : null;
  const api = [env.OFFICIUM_API_URL, backlog.apiUrl].find((u) => typeof u === 'string' && HTTP.test(u)) ?? 'https://javadaba.com/api';
  // comments and the on/off switch are not watcher settings
  const section = autoloop.watcher && typeof autoloop.watcher === 'object' ? autoloop.watcher : {};
  const overrides = Object.fromEntries(Object.entries(section).filter(([k]) => !k.startsWith('$') && k !== 'enabled'));
  return {
    config: {
      distro: m[1],
      repo: m[2].replace(/\\/g, '/') || '/',
      projectId,
      machine: machineOf(autoloop.machineName ?? backlog.machineName, env, host),
      officiumUrl: api.replace(/\/+$/, ''),
      docker: 'wsl',
      pollSeconds: 60,
      snapshotMinutes: 10,
      ...overrides,
      tree, // never overridden: the watcher watches the tree it was installed from
    },
  };
}
