import { mkdtempSync } from '../../../../tools/test-fixtures/temp-dir.mjs';
// The simulated world of the child launcher: the REAL tick/decide/transition over the REAL child launcher
// (its child files, list, stop and remove), with a fake `claude` that only sleeps, a fake clock, and pid
// liveness and transcripts the scenario sets. A supervisor restart is a new launcher over the same state dir.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../../scripts/lib/context.mjs';
import { tick } from '../../scripts/lib/supervisor.mjs';
import { createChild, killTree } from '../../scripts/lib/launchers/claude-code-child.mjs';
import { plan } from '../../scripts/lib/launchers/claude-code.mjs';

export const T0 = 1_000_000_000;

export function world(slotCount = 1, { transcript = true, template = 'p' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'child-world-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, '#!/bin/sh\nexec sleep 300\n');
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, 'state'));
  const ctx = { fs: (p) => p, stateDir: join(dir, 'state'), config: { ...DEFAULTS, pollSeconds: 15, startTimeoutSeconds: 120, idleMinutes: 30, doneGraceSeconds: 60, maxFailedStarts: 3, claude: { ...DEFAULTS.claude, command: bin, args: [] } } };
  const w = { dir, now: T0, ctx, markers: new Set(), idleMarks: new Set(), relaunch: new Map(), silent: new Set(), dead: new Set(), killed: [], rm: [], launches: [], stopped: [] };
  const mkLauncher = () => createChild(ctx, {
    command: bin,
    transcriptMtime: () => (transcript ? w.now : null),
    isAlive: (pid) => !w.dead.has(pid),
    kill: (pid) => { w.killed.push(pid); w.dead.add(pid); },
  });
  w.launcher = mkLauncher();
  w.restart = () => { w.launcher = mkLauncher(); }; // a supervisor that died and came back
  const deps = {
    agents: () => w.launcher.list(),
    now: () => w.now,
    readControl: () => ({}),
    marker: (slot) => w.markers.has(slot.n), clearMarker: (slot) => w.markers.delete(slot.n),
    idleMarker: (slot) => w.idleMarks.has(slot.n), clearIdle: (slot) => w.idleMarks.delete(slot.n),
    heldMarker: () => false,
    relaunchMarker: (slot) => w.relaunch.get(slot.n) ?? null, clearRelaunch: (slot) => w.relaunch.delete(slot.n),
    activity: (slot) => (w.silent.has(slot.n) ? T0 - 3_600_000 : w.now),
    launch: async (slot, prompt, env) => {
      const r = await w.launcher.launch(plan(ctx, slot, env, { args: [], env: {} }), { ...slot, worktree: dir }, prompt);
      w.launches.push({ slot: slot.n, run: slot.run, ...r });
      return r;
    },
    stop: (id) => { w.stopped.push(id); w.launcher.stop(id); },
    rm: (id) => { w.rm.push(id); w.launcher.remove(id); },
    claimOf: () => null, unitPhase: async () => null, needsResume: () => false,
    writeState: () => {}, refreshClaims: () => {}, log: () => {},
  };
  w.deps = deps;
  w.state = { machine: 'm', target: 't', source: 'flag', slots: Array.from({ length: slotCount }, (_, i) => ({ n: i + 1, setup: 'done', cards: 2, worktree: dir, run: { model: 'x', effort: 'y' } })) };
  w.step = async (seconds = 15) => {
    w.now += seconds * 1000;
    w.state = await tick(ctx, w.state, deps, template);
    return w.state;
  };
  w.pidOf = (n) => w.launcher.list().find((e) => e.name === `loop-${n}`)?.id;
  w.exit = (id) => w.dead.add(Number(id.slice(2))); // the -p process ended its turn
  w.finish = () => {
    for (const launch of w.launches) if (launch.id) killTree(Number(launch.id.slice(2)));
  };
  return w;
}
