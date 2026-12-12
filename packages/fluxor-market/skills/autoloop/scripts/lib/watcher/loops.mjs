// The other projects' loops on this machine. The watcher guarded only its own tree, so when it
// restarted WSL every other project's supervisor died with the share it ran from and stayed dead (2026-11-18:
// six hours, until a person restarted it). Now it finds every supervisor in the process list, remembers each
// one's arguments in the snapshot, and stops, restores and watches them all like its own.
import { DISCOVER, isLoopCli, loopCliPath, rootOfCli } from './runner.mjs';

const SUPERVISE = /(?:"([^"]+?autoloop\.mjs)"|(\S+?autoloop\.mjs))\s+supervise(?:\s|$)/;

/** Comparable form of a tree path: one separator, no trailing one. */
export const sameRoot = (a, b) => String(a).replace(/\//g, '\\').replace(/\\+$/, '') === String(b).replace(/\//g, '\\').replace(/\\+$/, '');

/** `{root, cli}` of every live supervisor in `stdout` (one command line per line), the watcher's own tree left out. */
export function parseSupervisors(stdout, cfg) {
  const found = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const m = SUPERVISE.exec(line);
    const cli = m && (m[1] ?? m[2]);
    if (!cli || !isLoopCli(cli, cfg)) continue;
    const root = rootOfCli(cli);
    if (sameRoot(root, cfg.tree) || found.some((f) => sameRoot(f.root, root))) continue;
    found.push({ root, cli });
  }
  return found;
}

/** Runs the process query; an error or a refusal finds nothing, never throws. */
export async function discover(exec, cfg, timeoutMs = 20_000) {
  try {
    const r = await exec(DISCOVER, timeoutMs);
    return r.code === 0 ? parseSupervisors(r.stdout, cfg) : [];
  } catch {
    return [];
  }
}

/** The other loops to look at: the ones found now plus the ones the snapshot remembers (a dead one is not in the process list). */
export function knownOthers(discovered, snapshot, cfg) {
  const all = [...discovered];
  for (const o of Array.isArray(snapshot?.others) ? snapshot.others : []) {
    if (o && isLoopCli(o.cli, cfg) && !sameRoot(o.root, cfg.tree) && !all.some((a) => sameRoot(a.root, o.root))) all.push({ root: rootOfCli(o.cli), cli: o.cli });
  }
  return all;
}

/** `node <cli> ...args` for another loop, or for the watcher's own loop when `cli` is omitted. */
export const loopCmdOf = (cfg, cli, ...args) => ({ exe: 'node', args: [cli ?? loopCliPath(cfg), ...args] });

/** The `start` arguments that put a loop back as the snapshot remembers it. */
export const startArgs = (l) => ['start', String(l.slots), '--target', l.target, ...(l.phases?.length ? ['--phases', l.phases.join(',')] : []), ...(l.standby ? ['--standby'] : [])];
