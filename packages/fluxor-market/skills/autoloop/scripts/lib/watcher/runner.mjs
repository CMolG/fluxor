// The watcher's only door to the machine: every command goes through `run`, which checks it against a
// closed allowlist (executable plus argv shape) before it spawns, and kills the whole process tree
// when its timeout expires. Commands are argv arrays and never run in a shell. No production access
// (no ssh, scp, rsync, nc, tmux) and no reboot (no shutdown, Restart-Computer, wsl --unregister) is
// expressible: anything off the table throws before spawning.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FORBIDDEN = /(^|[\\/])(ssh|scp|rsync|nc|ncat|tmux|shutdown|plink)(\.exe)?$/i;
const FORBIDDEN_WORDS = /\b(Restart-Computer|Stop-Computer|--unregister)\b/i;
const base = (exe) => String(exe).split(/[\\/]/).pop().toLowerCase();
const TOAST = '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications';
const isToast = (name, args) => name === 'powershell.exe' && args.length === 4 && eq(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']) && args[3].startsWith(TOAST);
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The loop's CLI inside the tree: a path relative to it, from config (`loopCli`), else where the harness pulls the skill. */
export const loopCliPath = (cfg) => `${cfg.tree}/${cfg.loopCli ?? '.harness/skills/autoloop/scripts/autoloop.mjs'}`;

// Another project's loop on the same machine: its CLI is an autoloop.mjs inside a harness folder of a
// tree under /home in the watcher's own distro, seen from Windows. Checked by shape, so the watcher can stop and
// start every loop it finds without a list anyone has to keep.
const CLI_SUFFIX = /[\\/](?:\.harness|harness\.local)[\\/]skills[\\/]autoloop[\\/]scripts[\\/]autoloop\.mjs$/;

/** The project root a loop CLI lives in. */
export const rootOfCli = (cli) => String(cli).replace(CLI_SUFFIX, '');

/** Is `cli` an autoloop CLI in a tree under /home of the watcher's distro, with no `..` and nothing a path cannot hold? */
export function isLoopCli(cli, cfg = {}) {
  if (typeof cli !== 'string' || !CLI_SUFFIX.test(cli) || /["\0\r\n]/.test(cli)) return false;
  if (cli.split(/[\\/]/).some((part) => part === '..')) return false;
  const m = /^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/]([^\\/]+)[\\/]home[\\/][^\\/]+/i.exec(rootOfCli(cli));
  return Boolean(m) && NAME.test(m[1]) && m[1] === cfg.distro;
}

/** The one process query the watcher runs: the command lines of every node.exe, to find the loops' supervisors. */
export const DISCOVER = {
  exe: 'powershell.exe',
  args: ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { $_.CommandLine }`],
};

/** Where the project's Docker lives: inside WSL (`docker: "wsl"`, the default on Windows) or on the host. */
export const dockerInfoCmd = (cfg, platform = process.platform) =>
  platform === 'win32' && (cfg.docker ?? 'wsl') === 'wsl'
    ? { exe: 'wsl.exe', args: ['-d', cfg.distro, '-e', 'docker', 'info'] }
    : { exe: 'docker', args: ['info'] };

/** The checked pid of a supervisor process: an integer, never a string a shell could read. */
export const isPid = (v) => Number.isInteger(v) && v > 4 && v < 2 ** 31;

/**
 * The allowlist: `cfg` is the watcher's config (distro, repo, tree, resetTask, dockerDesktop,
 * pidCheck). Returns a reason when the command is not allowed, else null.
 */
export function refusal({ exe, args }, cfg = {}) {
  if (typeof exe !== 'string' || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) return 'not an argv command';
  if (FORBIDDEN.test(exe) || args.some((a) => FORBIDDEN.test(a) || FORBIDDEN_WORDS.test(a))) return 'forbidden executable or argument';
  if (cfg.productionHost && [exe, ...args].some((a) => a.includes(cfg.productionHost))) return 'names the production host';
  const name = base(exe);
  const script = (cfg.repo || '') + '/ops/local-dev/after-wsl-restart.sh';
  switch (name) {
    case 'wsl.exe':
    case 'wsl': {
      if (eq(args, ['--shutdown'])) return null;
      const rest = args[0] === '-d' && NAME.test(args[1] ?? '') ? args.slice(2) : args;
      if (eq(rest, ['-e', '/bin/true']) || eq(rest, ['-e', 'docker', 'info'])) return null;
      const user = rest[0] === '-u' && rest[1] === 'root' ? rest.slice(2) : rest;
      if (user[0] === '--' && user[1] === 'bash' && user[2] === script && ['snapshot', 'restore', 'docker-up'].includes(user[3])) {
        return user.slice(4).every((a) => a === '--dry-run') ? null : 'unknown flag';
      }
      return 'wsl shape not allowed';
    }
    case 'schtasks.exe':
    case 'schtasks':
      return cfg.resetTask && eq(args, ['/Run', '/TN', cfg.resetTask]) ? null : 'schtasks shape not allowed';
    case 'claude':
    case 'claude.exe':
      return eq(args, ['agents', '--json']) ? null : 'claude shape not allowed';
    case 'docker':
    case 'docker.exe':
      return eq(args, ['info']) ? null : 'docker shape not allowed';
    case 'node':
    case 'node.exe':
      return (args[0] === loopCliPath(cfg) || isLoopCli(args[0], cfg)) && ['stop', 'start', 'status'].includes(args[1]) ? null : 'node shape not allowed';
    case 'taskkill.exe':
    case 'taskkill':
      return (args.length === 2 || (args.length === 3 && args[2] === '/F')) && args[0] === '/PID' && isPid(Number(args[1])) && /^\d+$/.test(args[1]) && cfg.pidCheck?.(Number(args[1]))
        ? null
        : 'taskkill needs a checked supervisor pid';
    default:
      if (name === 'powershell.exe' && eq(args, DISCOVER.args)) return null;
      return exe === cfg.dockerDesktop && args.length === 0 ? null : isToast(name, args) ? null : 'executable not allowed';
  }
}

/** Kills the process and everything it started. */
function killTree(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

/**
 * The loop's CLI finds its project from its working directory, so it runs inside the tree: from the
 * watcher's own folder it answers "not a git repository", and the watcher never saw the loop nor
 * restarted it after a repair. Every other command keeps the watcher's directory.
 */
export function spawnCwd(cmd, cfg) {
  if (!['node', 'node.exe'].includes(cmd.exe)) return {};
  if (cfg?.tree && cmd.args[0] === loopCliPath(cfg)) return { cwd: cfg.tree };
  return isLoopCli(cmd.args[0], cfg) ? { cwd: rootOfCli(cmd.args[0]) } : {};
}

/**
 * Runs an allowed command with a hard timeout: `{ code, stdout, stderr, timedOut, ms }`. `spawn` is
 * injectable so a test drives it with a fake; the default one makes its own process group.
 */
export function run(cmd, { cfg, timeoutMs, spawn = nodeSpawn } = {}) {
  const why = refusal(cmd, cfg);
  if (why) throw new Error(`watcher command refused: ${why}: ${cmd.exe}`);
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(cmd.exe, cmd.args, { shell: false, detached: process.platform !== 'win32', windowsHide: true, ...spawnCwd(cmd, cfg) });
    const done = (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.slice(-8192), stderr: stderr.slice(-8192), timedOut, ms: Date.now() - started });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      done(null);
    }, timeoutMs);
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', () => done(null));
    child.on('close', (code) => done(code));
  });
}
