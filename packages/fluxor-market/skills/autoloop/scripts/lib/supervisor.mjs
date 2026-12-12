// The supervisor: no model, one process, detached from the session that launched it. It keeps one
// background agent session alive per slot, each in its own worktree, and recycles it once its card
// has left its phase, so every card starts with a clean context. Every call to the agent CLI goes
// through the launcher of the run's provider (`lib/launchers/`).
//
// What it reads each poll: the launcher's session list (a background session is `status: busy|idle`),
// the slot's done marker, and the launcher's activity read (the mtime of the session's transcript).
import { workerMismatch } from './worker-parity.mjs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { handOver, list as listClaims, refresh, release as releaseClaim, setAside as setAsideClaim, takeBack as takeBackClaim } from './claims.mjs';
import { handOff } from './hand-off.mjs';
import { pickFor, shelve } from './launch-pick.mjs';
import { adopt, freeWorktree } from './orphans.mjs';
import { withWslenv } from './context.mjs';
import { afterRun, beforeLaunch, needsPoster } from './final-reply.mjs';
import { due, enabled, liaisonSlot, liaisonSpawn, openCommand, parse } from './liaison.mjs';
import { dueRemote, parseOrder, remoteEnabled, remoteEnv, standbyAfter } from './remote.mjs';
import { launcherFor, providerOf } from './launchers/index.mjs';
import { parseAgents, projectDirName } from './launchers/claude-code.mjs';
import { isRole, launchable, releaseLease, runRole, validProvider } from './pick-run.mjs';
import { recoverUsage } from './usage-recovery.mjs';
import { availableMemoryGiB } from './host-memory.mjs';
import { promptFor, readLaunchUnit, unitEnv } from './launch-prompt.mjs';
import { selectAuthorWindow } from './author-window.mjs';
import { writeSession } from './session-block.mjs';
import { stepOnIdle } from './on-idle.mjs';
import { stepBaseline } from './baseline.mjs';
import { quote } from './shell-quote.mjs';
import { acknowledgeReport, pendingReport, stepSweep } from './sweep-step.mjs';
import { sweepLauncher } from './sweep-launch.mjs';
import { decide, transition } from './slot-decisions.mjs';
import { divertable, lightEnv, lightNote, needsResume, unitPhaseFrom } from './divert.mjs';
import { envDown } from './env-down.mjs';
import { divertPhases, expire, heavyConfig, heavyStep, readGrant, readLease, writeGrant, UNSAFE_GIT_FILES } from './heavy-run.mjs';
import { TIERS, toolSurface } from './tiers.mjs';
import { endedOnQuestion } from './ended-on-question.mjs';
import { STALL_SESSIONS, noteEnd, progressed, stalled } from './stalls.mjs';
import { builds, laneOf, slotPhases } from './lanes.mjs';
import { stepProfile } from './profiles.mjs';

/** The last message of a silent end when it asked a person with no wall raised, else ''. Never throws. */
function askedAPerson(deps, slot) {
  try {
    const path = deps.transcriptOf?.(slot);
    const r = path ? endedOnQuestion(readFileSync(path, 'utf8')) : null;
    return r?.asked ? r.text : '';
  } catch {
    return '';
  }
}

export { decide, parseAgents, projectDirName, transition };

const noLauncher = (provider) => `no launcher for provider ${provider} on this machine`;

/**
 * memory admission: why `slot` may not start a session now, or null. Under `admission.minFreeGb`
 * of available memory no session starts; a slot that builds also needs `admission.buildFreeGb`. A reading that failed
 * holds nothing back.
 */
export function shortOfMemory(cfg, state, slot, freeGb) {
  const floor = Math.max(cfg?.admission?.minFreeGb ?? 0, builds(state, slot) ? cfg?.admission?.buildFreeGb ?? 0 : 0);
  if (!(floor > 0) || typeof freeGb !== 'number' || Number.isNaN(freeGb) || freeGb >= floor) return null;
  return `${freeGb.toFixed(1)} GiB available, under the ${floor} GiB floor${builds(state, slot) ? ' of a building slot' : ''}`;
}

/**
 * What a launch of `slot` starts its agent CLI with: the launcher's arguments for the run, the tier's tools held
 * back, and the environment with the tier in it. Throws for a provider with no launcher: a start never falls
 * back to another one.
 */
export function launchPlan(ctx, slot, env) {
  const provider = providerOf(slot.run);
  const launcher = launcherFor(ctx, provider);
  if (!launcher) throw new Error(noLauncher(provider));
  const plan = launcher.plan(ctx, slot, env, toolSurface(slot.run?.toolTier, ctx.config.tiers, launcher.tierArgs));
  return slot.workerContext?.args?.length ? { ...plan, args: [...plan.args, ...slot.workerContext.args] } : plan;
}

/** A sampler: `{cpuPercent, freeMemoryGb}`, the CPU being the busy share since the previous call. */
function cpuSampler() {
  const total = () => cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return [a[0] + t, a[1] + c.times.idle]; }, [0, 0]);
  let last = total();
  return () => {
    const cur = total();
    const span = cur[0] - last[0];
    const cpuPercent = span > 0 ? (100 * (span - (cur[1] - last[1]))) / span : 0;
    last = cur;
    return { cpuPercent, freeMemoryGb: availableMemoryGiB() };
  };
}

export function renderPrompt(template, vars) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

export function slotVars(ctx, slot, state) {
  const machine = `${state.machine}-loop-${slot.n}`;
  return {
    MACHINE: machine,
    SLOT: slot.n,
    SLOTS: state.slots.length,
    TARGET: state.target,
    TARGET_SOURCE: state.source,
    WORKTREE: slot.worktree,
    REMOTE: ctx.config.remote,
    CLI: ctx.config.cli ?? 'node .harness/skills/autoloop/scripts/autoloop.mjs',
    DONE_MARKER: ctx.config.doneMarker,
    MODEL: slot.run?.model ?? 'unknown',
    EFFORT: slot.run?.effort ?? 'unknown',
    // With tiers off the tier names nothing the launch uses: `off` tells the worker to compare model and effort only.
    TIER: ctx.config.tiers?.enabled === true ? slot.run?.toolTier ?? 'unknown' : 'off',
    CARD: slot.card ?? 'none',
    ROLE: runRole(slot) ?? '', // the role the picked card's run is for; a no-card launch carries none
    // One sentence that never puts a key beside the word none: 42 sessions read "`KEY` (`none`: ...)" as a card named none.
    PICK: pickLine(slot),
    PORT_OFFSET: slot.n * ctx.config.portOffsetStep,
    PHASES: slotPhases(state, slot)?.length ? slotPhases(state, slot).join(', ') : 'all',
    // The environments the preflight found down, as the pick was told them: the session passes them to `cards.next`.
    ENV_DOWN: (ctx.envDown ?? []).join(','),
    IDLE_RETRY: ctx.config.idleRetryMinutes,
    LIGHT: lightNote(slot.light, divertPhases(ctx.config, slotPhases(state, slot))),
  };
}

/** The sentence that tells the session which card its run was picked for: a card to claim, a claim to resume, or none. */
function pickLine(slot) {
  if (slot.card) return `Your card is \`${slot.card}\`: claim it in step 3.`;
  if (slot.resumes) return `Step 2 resumes your claim \`${slot.resumes}\`: this run and role are that card's.`;
  return "No card was picked for you: take step 3's fallback.";
}

export function slotEnv(ctx, slot, state, vars) {
  const env = {
    AUTOLOOP_SLOT: String(slot.n),
    AUTOLOOP_SLOTS: String(state.slots.length),
    AUTOLOOP_PORT_OFFSET: String(vars.PORT_OFFSET),
    AUTOLOOP_TARGET: state.target,
    AUTOLOOP_MACHINE: vars.MACHINE,
    AUTOLOOP_RUN_PROVIDER: providerOf(slot.run),
    ...(state.cards ? { AUTOLOOP_CARDS: state.cards.join(',') } : {}),
    ...(slot.workerContext?.env ?? {}),
    // The run this session was launched on, so `relaunch` can refuse a restart onto the same run.
    ...(slot.run?.model && slot.run?.effort ? { AUTOLOOP_RUN_MODEL: slot.run.model, AUTOLOOP_RUN_EFFORT: slot.run.effort } : {}),
    ...(runRole(slot) ? { AUTOLOOP_RUN_ROLE: runRole(slot) } : {}),
    ...(slot.run?.authorWindow ? { AUTOLOOP_AUTHOR_WINDOW: slot.run.authorWindow.key,
      ...(slotPhases(state, slot)?.length ? { AUTOLOOP_PHASES: slotPhases(state, slot).join(',') } : {}) } : {}),
    // A diverted session's own tools (local-tests.mjs) refuse to run while it is light.
    ...lightEnv(slot.light, divertPhases(ctx.config, slotPhases(state, slot))),
    // the slot's lane, for the tools that read it (local-tests.mjs, detached.mjs).
    ...(laneOf(state.lanes, slot.n) ? { AUTOLOOP_LANE: laneOf(state.lanes, slot.n).name } : {}),
    ...unitEnv(ctx, slot),
    // The unit this session was handed or resumes: `done` and `idle` answer for it even when nothing was claimed.
    ...(slot.unitKey ? { AUTOLOOP_PICK: slot.unitKey } : {}),
  };
  for (const [k, v] of Object.entries(ctx.config.env ?? {})) env[k] = renderPrompt(String(v), vars);
  return env;
}

/** The real world: the provider's launcher, the filesystem and the clock. Tests inject their own. */
export function liveDeps(ctx) {
  const cleanups = new Set(); // onPause commands in flight: `supervise` waits for them before it logs `stopped`
  const launcher = (provider) => launcherFor(ctx, providerOf({ provider }));
  return {
    // The sessions of every provider this machine launches, each read by its own launcher; one list that fails makes the poll unknown.
    agents() {
      const lists = launchable(ctx.config).flatMap((p) => launcher(p) ?? []).map((l) => l.list());
      return lists.includes(null) ? null : lists.flat();
    },
    workerMismatch: slot => workerMismatch(ctx, slot),
    async launch(slot, prompt, baseEnv) {
      const l = launcherFor(ctx, providerOf(slot.run));
      if (!l) return { error: noLauncher(providerOf(slot.run)) }; // a failed start, never a launch on another provider
      try {
        return await l.launch(launchPlan(ctx, slot, baseEnv), slot, prompt);
      } catch (e) {
        return { error: String(e.message ?? e) }; // a refused plan (a tier or effort the provider cannot hold) is a failed start
      }
    },
    writeSession: (slot, vars) => writeSession(ctx.fs(`${ctx.stateDir}/slot-${slot.n}.session.json`), vars),
    postsFinalReply: (provider) => launcher(provider)?.postsFinalReply === true,
    finalResult: (id, provider) => launcher(provider)?.result?.(id) ?? null, // {replyFile, streamFile, exitCode, killed} once the run ended
    stop: (id, provider) => launcher(provider)?.stop(id),
    rm: (id, provider) => launcher(provider)?.remove(id),
    marker: (slot) => existsSync(ctx.fs(`${slot.worktree}/${ctx.config.doneMarker}`)),
    clearMarker: (slot) => rmSync(ctx.fs(`${slot.worktree}/${ctx.config.doneMarker}`), { force: true }),
    relaunchMarker(slot) {
      const r = readJsonSafe(ctx.fs(`${slot.worktree}/${ctx.config.relaunchMarker}`));
      if (r?.reselect && r.reselect === slot.unitKey && r.reselect === slot.run?.authorWindow?.key) return { reselect: r.reselect };
      if (!r?.model || !r?.effort) return null;
      // A tier the supervisor does not know is no relaunch at all: it would otherwise start the session unheld.
      if (r.toolTier !== undefined && !TIERS.includes(r.toolTier)) return null;
      // A marker that names no tier keeps the one the slot runs held under: a held session does not drop its hold by relaunching.
      const toolTier = r.toolTier ?? (TIERS.includes(slot.run?.toolTier) ? slot.run.toolTier : undefined);
      // The provider rides along like the tier: a relaunch onto another provider's cell must not restart on Claude Code.
      if (r.provider !== undefined && !validProvider(r.provider)) return null;
      const provider = r.provider ?? slot.run?.provider;
      const role = isRole(r.role) ? r.role : undefined;
      return { model: String(r.model), effort: String(r.effort), ...(r.contextNote && r.contextNote.key === slot.unitKey && typeof r.contextNote.note === 'string' ? { contextNote: r.contextNote } : {}), ...(role ? { role } : {}), ...(toolTier ? { toolTier } : {}), ...(provider ? { provider } : {}) };
    },
    clearRelaunch: (slot) => rmSync(ctx.fs(`${slot.worktree}/${ctx.config.relaunchMarker}`), { force: true }),
    idleMarker: (slot) => existsSync(ctx.fs(`${slot.worktree}/${ctx.config.idleMarker}`)),
    heldMarker: (slot) => existsSync(ctx.fs(`${slot.worktree}/${ctx.config.heldMarker ?? '.claude/autoloop.held'}`)),
    hold(slot) {
      // The card's work survives its slot: committed and pushed on its branch, claim released, marker cleared.
      const cwd = slot.worktree;
      const key = /^wt\/(.+)$/.exec(ctx.git(['branch', '--show-current'], { cwd }).stdout.trim())?.[1];
      if (!key) return rmSync(ctx.fs(`${slot.worktree}/${ctx.config.heldMarker ?? '.claude/autoloop.held'}`), { force: true });
      ctx.git(['add', '-u'], { cwd });
      ctx.git(['commit', '-q', '-m', `wip(${key}): held at the spend cap`], { cwd });
      ctx.git(['push', '-q', ctx.config.remote, `wt/${key}`], { cwd });
      releaseClaim(ctx.fs(`${ctx.stateDir}/claims`), key, { slot: String(slot.n) });
      rmSync(ctx.fs(`${slot.worktree}/${ctx.config.heldMarker ?? '.claude/autoloop.held'}`), { force: true });
    },
    yieldClaim(slot, key) {
      const git = args => ctx.git(args, { cwd: slot.worktree });
      const branch = git(['branch', '--show-current']);
      if (branch.status !== 0 || git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) return false;
      if (branch.stdout.trim() === `wt/${key}`) {
        if (!shelve(git, { key, remote: ctx.config.remote, from: slot.n }).ok) return false;
      } else if (branch.stdout.trim() || git(['status', '--porcelain']).stdout.trim()) return false;
      return releaseClaim(ctx.fs(`${ctx.stateDir}/claims`), key, { slot: String(slot.n) });
    },
    setAside(slot, key, until) {
      // A stalled unit leaves its slot only with its work on the remote and its branch free (launch-pick.mjs).
      const left = shelve((args) => ctx.git(args, { cwd: slot.worktree }), { key, remote: ctx.config.remote, from: slot.n });
      if (!left.ok) {
        ctx.log?.(`slot ${slot.n}: kept ${key}: ${left.reason}`);
        return false;
      }
      return setAsideClaim(ctx.fs(`${ctx.stateDir}/claims`), key, { slot: String(slot.n), until });
    },
    handOff: (slot) => handOff((args) => ctx.git(args, { cwd: slot.worktree }), { remote: ctx.config.remote }),
    takeBack: (slot) => takeBackClaim(ctx.fs(`${ctx.stateDir}/claims`), { slot: String(slot.n) }),
    clearIdle: (slot) => rmSync(ctx.fs(`${slot.worktree}/${ctx.config.idleMarker}`), { force: true }),
    activity: (slot, session) => launcherFor(ctx, providerOf(slot.run))?.activity(slot, session) ?? null,
    pending: (slot, session) => launcherFor(ctx, providerOf(slot.run))?.pending?.(slot, session) ?? null,
    transcriptOf: (slot) => launcherFor(ctx, providerOf(slot.run))?.transcript?.(slot) ?? null,
    sessionOf: (slot) => launcherFor(ctx, providerOf(slot.run))?.sessionOf?.(slot) ?? null,
    readJson: (path) => readJsonSafe(path),
    writeJson: (path, value) => writeFileSync(path, `${JSON.stringify(value)}\n`),
    setup(slot, env) {
      // Asynchronous: one slot installing its dependencies holds up no other slot.
      const log = ctx.fs(`${ctx.stateDir}/setup-${slot.n}.log`);
      const cmd = ctx.distro
        ? ['wsl.exe', ['-d', ctx.distro, '--cd', slot.worktree, '--', 'bash', '-lc', ctx.config.setup]] // a login shell: package managers live on the profile's PATH
        : ['sh', ['-c', ctx.config.setup]];
      return new Promise((resolve) => {
        const child = spawn(cmd[0], cmd[1], {
          cwd: ctx.distro ? undefined : slot.worktree,
          env: withWslenv({ ...process.env, ...env }, Object.keys(env)),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('error', (e) => resolve({ ok: false, error: String(e) })); // unhandled, it ends the supervisor
        child.on('close', (code) => {
          writeFileSync(log, out);
          resolve(code === 0 ? { ok: true } : { ok: false, error: `setup exited ${code}; see ${log}` });
        });
      });
    },
    runLiaison(command, env) {
      // Asynchronous, so no poll waits on it. The command is the project's own shell line.
      return new Promise((resolve) => {
        const [file, args, options] = liaisonSpawn(ctx, command, env, process.env);
        const child = spawn(file, args, options);
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.on('error', (e) => resolve({ error: String(e) }));
        child.on('close', (code, signal) => resolve(code === 0 ? { stdout: out } : { error: `exit ${code ?? signal}${out.trim() ? `: ${out.trim().slice(0, 160)}` : ''}` }));
      });
    },
    // The Run sweep's own line: the loop's `sweep-run`, which holds a run-queue token and measures the branch tip.
    sweepLine: (sweep) => `${ctx.config.cli ?? 'node .harness/skills/autoloop/scripts/autoloop.mjs'} sweep-run --branch ${quote(sweep.branch)} --request ${quote(sweep.requestId)}`,
    ...sweepLauncher(ctx),
    openUrl(url) {
      const [file, args] = openCommand(process.platform, process.env, url);
      const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {}); // a browser that will not open decides nothing
      child.unref();
    },
    readLease: () => readLease(ctx.fs(`${ctx.stateDir}/heavy-run`)),
    expireLease: (now) => expire(ctx.fs(`${ctx.stateDir}/heavy-run`), now),
    writeGrant(lease, now) {
      if (readGrant(ctx.fs(`${ctx.stateDir}/heavy-run`))?.leaseId !== lease.id) writeGrant(ctx.fs(`${ctx.stateDir}/heavy-run`), lease, now);
    },
    // CPU over the interval since the last sample, and free memory, both on this host: where the pressure is.
    sample: cpuSampler(),
    freeGb: availableMemoryGiB,
    safePoint(slot) {
      const dir = ctx.git(['rev-parse', '--absolute-git-dir'], { cwd: slot.worktree }).stdout.trim();
      if (!dir) return false; // unknown is not safe
      // An `integrate` in progress is a MERGE_HEAD (or a detached merge's lock) in the same git dir.
      return !UNSAFE_GIT_FILES.some((f) => existsSync(ctx.fs(`${dir}/${f}`)));
    },
    // The idle hook: a detached project command, stopped through its process group.
    startIdle(command) {
      const child = spawn(command, { shell: true, detached: true, stdio: 'ignore', env: { ...process.env, AUTOLOOP_STATE_DIR: ctx.stateDir } });
      child.on('error', () => {});
      child.unref();
      return child.pid;
    },
    idleAlive(pid) {
      try { process.kill(pid, 0); return true; } catch { return false; }
    },
    stopIdle(pid) {
      // The stop file is the primary stop (a Windows supervisor cannot kill a WSL group); the kill is best effort.
      try {
        mkdirSync(ctx.fs(`${ctx.stateDir}/proof-audit`), { recursive: true });
        writeFileSync(ctx.fs(`${ctx.stateDir}/proof-audit/stop`), String(Date.now()));
      } catch { /* best effort */ }
      try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
    },
    onPause(slot) {
      const command = ctx.config.heavyRun?.onPause?.command;
      if (!command) return;
      const run = this.runLiaison(command, { AUTOLOOP_SLOT: String(slot.n), AUTOLOOP_WORKTREE: slot.worktree }).then((r) => {
        if (r.error) console.log(`${new Date().toISOString()} slot ${slot.n}: onPause failed (${r.error})`);
      });
      cleanups.add(run);
      run.finally(() => cleanups.delete(run));
    },
    settle: () => Promise.allSettled([...cleanups]),
    now: () => Date.now(),
    readControl: () => readJsonSafe(ctx.fs(`${ctx.stateDir}/control.json`)) ?? {},
    writeState: (state) => writeAtomic(ctx.fs(`${ctx.stateDir}/state.json`), state),
    refreshClaims: (slots) => refresh(ctx.fs(`${ctx.stateDir}/claims`), slots),
    claimOf: (slot) => listClaims(ctx.fs(`${ctx.stateDir}/claims`)).find((c) => c.slot === String(slot.n))?.key ?? null,
    needsResume: (slot) => needsResume((args) => ctx.git(args, { cwd: slot.worktree })),
    // `done --forced` writes its reason into the marker (finish.mjs): an exit, not progress.
    forcedDone: (slot) => {
      try { return readFileSync(ctx.fs(`${slot.worktree}/${ctx.config.doneMarker}`), 'utf8').includes(' forced:'); } catch { return false; }
    },
    branchTip: (slot, key) => ctx.git(['rev-parse', '-q', '--verify', `refs/heads/wt/${key}`], { cwd: slot.worktree }).stdout.trim() || null,
    unitPhase(slot, key) {
      return unitPhaseFrom(this.runLiaison.bind(this), ctx.config.doneCheck?.command, slot, key);
    },
    // A stale claim has no live supervisor behind it and may be taken over, so its card is still for the picking.
    liveClaims: () => listClaims(ctx.fs(`${ctx.stateDir}/claims`)).filter((c) => !c.stale).map((c) => c.key),
    // The slot's worktree path names its number; the orphan's is the same path with the orphan's.
    adoptOrphan: (slot, running) => adopt({
      claims: () => listClaims(ctx.fs(`${ctx.stateDir}/claims`)),
      free: (o) => {
        const cwd = slot.worktree.replace(/\d+$/, o.slot);
        return freeWorktree((args) => ctx.git(args, { cwd }), { exists: existsSync(ctx.fs(cwd)), key: o.key, from: o.slot });
      },
      handOver: (o) => handOver(ctx.fs(`${ctx.stateDir}/claims`), o.key, { from: o.slot, to: slot.n }),
      log: (line) => console.log(`${new Date().toISOString()} ${line}`),
    }, slot, running),
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  };
}

export function readJsonSafe(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, path);
}

let liaisonResult = null; // the answer of the liaison command in flight, read by the next poll
let liaisonRunning = false;

const setupResults = new Map(); // slot -> result of its asynchronous setup, read by the next poll

// The remote command in flight and its answer, read by the next poll: one per supervisor (its `deps`), so two
// supervisors in one process, tests included, never read each other's answer.
const remoteFlights = new WeakMap();
const flightOf = (deps) => remoteFlights.get(deps) ?? remoteFlights.set(deps, { result: null, running: false }).get(deps);

/** One poll over every slot. Returns the new state; `deps` does the I/O. */
/** One step of a poll: when it throws, the poll logs it and keeps `kept`, and the supervisor lives on. */
function guarded(deps, name, step, kept) {
  try {
    return step();
  } catch (e) {
    deps.log(`poll failed (${name}: ${e.message})`);
    return kept;
  }
}

export async function tick(ctx, state, deps, template) {
  const control = deps.readControl();
  const stop = Boolean(control.stop);
  // Standby (the remote switch's stop, or `start --standby`): every session stopped, none launched.
  const standby = Boolean(state.standby);
  if (control.target && control.target !== state.target) {
    deps.log(`control branch: ${state.target} -> ${control.target}`);
    state = { ...state, target: control.target, source: control.source ?? state.source };
  }
  const agents = deps.agents();
  const now = deps.now();
  const heavy = guarded(deps, 'heavy', () => readHeavy(ctx, state, deps, now), { active: false, live: false, next: state.heavy ?? null });
  const slots = [];
  let launched = false; // a slot started a session this poll: the idle hook yields
  const handedOut = state.cards ? state.slots.filter(s => s.id && s.unitKey).map(s => s.unitKey) : [];
  const handoffs = new Map(); // authoritative rows are shared only within this supervisor poll
  let stalls = state.stalls ?? {}; // units whose last sessions moved nothing (stalls.mjs)
  for (const before of state.slots) {
    try {
      slots.push(await step(before));
    } catch (e) {
      // One slot that throws costs that slot this poll, not the sessions the others launched in it.
      deps.log(`slot ${before.n}: poll failed, kept as it was (${e.message})`);
      slots.push(before);
    }
  }
  async function step(slot) {
    const session = agents?.find((a) => a.id === slot.id) ?? null;
    if (session) slot = { ...slot, seen: true, status: session.status, ...(session.sessionId ? { sessionId: session.sessionId } : {}) };
    if (agents === null && slot.id && !(stop || standby)) return slot; // `claude agents` failed this poll: an absent session proves nothing
    if (!heavy.active && slot.paused) {
      // The heavy run ended, crashed or expired: the paused session is dropped and a new one resumes the card.
      deps.rm(slot.pausedSession);
      deps.log(`slot ${slot.n}: resumed after a heavy run`);
      slot = { ...slot, paused: null, pausedSession: null };
    }
    const diverted = await divertable(ctx, state, slot, heavy, deps);
    if (diverted.probe !== (slot.divertProbe ?? null)) slot = { ...slot, divertProbe: diverted.probe };
    const obs = {
      heavy: heavy.active ? { holderSlot: heavy.holderSlot, requestedAt: heavy.requestedAt } : null,
      divert: diverted.divert,
      safePoint: heavy.active && slot.id ? Boolean(deps.safePoint?.(slot)) : false,
      session,
      stop: stop || standby,
      marker: slot.id ? deps.marker(slot) : false,
      relaunch: slot.id ? deps.relaunchMarker(slot) : null,
      idle: slot.id ? deps.idleMarker(slot) : false,
      held: slot.id ? Boolean(deps.heldMarker?.(slot)) : false,
      activity: session ? deps.activity(slot, session) : null,
    };
    // Read only for a session whose turn ended with no marker: what it still waits on decides how long it keeps its slot.
    const ended = session?.status === 'idle' && !obs.marker && !obs.relaunch && !obs.idle && !obs.held;
    obs.pending = ended ? (deps.pending?.(slot, session) ?? null) : null;
    const action = decide(slot, obs, ctx.config, now);
    // Reconcile a terminating session before its rollout and launch identity are recycled.
    const machine = slotVars(ctx, slot, state).MACHINE;
    await recoverUsage(deps, ctx.config, slot, action, { AUTOLOOP_MACHINE: machine, OFFICIUM_MACHINE: machine, AUTOLOOP_SLOT: String(slot.n) });
    let result = {};
    if (action === 'launch') {
      // no session starts while free memory is under the floor, a building one under its own.
      const short = shortOfMemory(ctx.config, state, slot, deps.freeGb?.());
      if (short) {
        if (!slot.heldBack) deps.log(`slot ${slot.n}: held back, ${short}`);
        return { ...slot, heldBack: true };
      }
      if (slot.heldBack) slot = { ...slot, heldBack: false };
      const mismatch = deps.workerMismatch?.(slot);
      if (mismatch) {
        const reason = 'worker harness mismatch: ' + mismatch;
        deps.log('slot ' + slot.n + ': ' + reason + '. Reconcile the harness before restarting.');
        return { ...slot, disabled: true, reason };
      }
      launched = true;
      // Start on the run the next card asks for, so no session is spent only on relaunching. A slot that a
      // relaunch just restarted keeps its run. A slot that holds a claim asks for THAT card's run (it resumes
      // it: its own last run may be the card of another phase or role); any other asks for the first
      // card no slot on this machine holds, so six slots do not all start on the run of one card.
      // The card the run was picked for is handed to the session ({{CARD}}), which claims it instead of ranking the
      // backlog again: a second ranking took another card and relaunched (39 of 99 sessions, measured on 2026-10-21).
      const before = slot;
      // A diverted launch is light for as long as its slot keeps relaunching under the lease.
      slot = { ...slot, card: null, resumes: null, finalReply: undefined, light: Boolean(obs.divert) };
      if (slot.light) deps.log(`slot ${slot.n}: diverted to ${divertPhases(ctx.config, slotPhases(state, slot)).join(', ')} during a heavy run`);
      let blockedKeys = [];
      let blocked = null; // why the pick found only cards this machine cannot launch (launch-pick.mjs)
      let leased = null; // the unit next-run leased to this slot's machine, put down if the launch fails
      let preparedUnit;
      // A claim of a slot this run does not start is adopted before any new pick, never left unseen.
      if (!state.cards && !slot.light && !slot.keepRun && !deps.claimOf?.(slot)) deps.adoptOrphan?.(slot, state.slots.map((s) => s.n));
      // A context renewal needs a confirmed unit even when the run itself is unchanged.
      if (slot.contextNote && !ctx.config.pickRun?.command) {
        const held = deps.claimOf?.(slot);
        const resumes = held && held === slot.contextNote.key ? held : null;
        slot = { ...slot, resumes, unitKey: resumes, contextNote: resumes ? slot.contextNote : undefined };
      }
      if (ctx.config.pickRun?.command && (!slot.keepRun || slot.contextNote || ctx.config.pickRun.readinessCommand || state.cards)) {
        const base = { AUTOLOOP_MACHINE: slotVars(ctx, slot, state).MACHINE };
        if (state.cards) base.AUTOLOOP_CARDS = state.cards.join(',');
        // A run restricted to some phases picks only in them: a review-only loop was started on cards it could only release.
        // a slot in a lane picks in its lane's phases.
        const phases = slotPhases(state, slot);
        if (phases?.length) base.AUTOLOOP_PHASES = phases.join(',');
        if (slot.light) base.AUTOLOOP_PHASES = divertPhases(ctx.config, phases).join(',');
        // The environments the preflight found down: the pick leaves out the reviews that need them.
        const down = await envDown((deps.envCache ??= {}), { config: ctx.config, now, run: (command) => deps.runLiaison(command, {}) });
        ctx.envDown = down;
        if (down.length) base.AUTOLOOP_ENV_DOWN = down.join(',');
        // Never a silent substitution, and a stalled claim resumes only when nothing else is there (launch-pick.mjs).
        const { picked, claimed, refused, parked, retryOnChange, admission } = await pickFor(ctx, deps, slot, { base, handedOut, stalls, now, cards: state.cards, handoffs });
        // The pick's raw outcome, so a launch that answered no card can be explained later.
        deps.log(`slot ${slot.n}: pick ${picked ? `${picked.card ?? claimed ?? 'no card'} (${picked.role ?? 'no role'}, ${picked.model}/${picked.effort})` : 'answered no run'}`);
        if (parked) {
          if (retryOnChange) {
            if (!before.waitingForReadiness) deps.log(`slot ${slot.n}: waiting for actionable work`);
            return { ...before, id: null, waitingForReadiness: true, parkedUntil: now + ctx.config.pollSeconds * 1000 };
          }
          deps.log(`slot ${slot.n}: parked: ${claimed} is cooling down and nothing else is answered`);
          return transition(before, 'park', {}, ctx.config, now);
        }
        if (!picked && refused?.length) {
          blocked = `no work processed: no launcher for ${refused.join(', ')}`;
          blockedKeys = refused.map((r) => r.split(' ')[0]);
        }
        if (picked) {
          leased = picked.card ?? claimed;
          if (slot.contextNote && (claimed !== slot.contextNote.key || leased !== claimed)) slot.contextNote = undefined;
          const { card, ...run } = picked;
          slot = { ...slot, waitingForReadiness: false, run, card: claimed ? null : (card ?? null), resumes: claimed };
          if (slot.skipAuthorFor !== leased) delete slot.skipAuthorFor;
          if (admission?.status === 'refine' && ctx.config.contextEconomy?.authorWindow && !slot.skipAuthorFor) {
            try {
              preparedUnit = await readLaunchUnit(ctx, deps, slot, base.AUTOLOOP_MACHINE);
              const author = selectAuthorWindow(ctx.config.contextEconomy.authorWindow, slot, preparedUnit, phases, admission);
              if (author) {
                slot.run = author;
                deps.log(`slot ${slot.n}: author window for ${leased} (${run.model} -> ${author.model}, ${run.role})`);
              }
            } catch (error) {
              await releaseLease(deps, ctx.config, leased, { AUTOLOOP_MACHINE: base.AUTOLOOP_MACHINE });
              throw error;
            }
          }
          if (slot.card) handedOut.push(slot.card);
        } else if (slot.run?.role) {
          // No card was picked: the previous card's role is no part of this run. Model and effort stay.
          const { role, authorWindow, ...run } = slot.run;
          slot = { ...slot, run };
        }
        // The unit this session works and its branch tip now, to tell at its end whether it moved anything.
        slot = { ...slot, unitKey: leased, unitTip: leased ? (deps.branchTip?.(slot, leased) ?? null) : null };
      }
      if (blocked) {
        // Nothing launchable: no session, since one of another provider would claim no card. The refused cards' leases are put down.
        deps.log(`slot ${slot.n}: ${blocked}`);
        for (const key of blockedKeys) await releaseLease(deps, ctx.config, key, { AUTOLOOP_MACHINE: slotVars(ctx, slot, state).MACHINE });
        return { ...slot, id: null, blocked, parkedUntil: now + ctx.config.idleRetryMinutes * 60_000 };
      }
      const vars = slotVars(ctx, slot, state);
      // Read again for every launch, so an edit to the prompt reaches the next session.
      const text = typeof template === 'function' ? template() : template;
      const provider = providerOf(slot.run);
      const refused = needsPoster(deps, ctx.config, provider);
      const gate = refused ? {} : await beforeLaunch(deps, ctx.config, slot, { AUTOLOOP_MACHINE: vars.MACHINE, ...(slot.card ? { AUTOLOOP_CARD: slot.card } : {}) }, provider);
      if (gate.skip) {
        deps.log(gate.skip);
        return before; // a failed count is not a failed start: nothing launched this poll
      }
      if (!refused) deps.writeSession?.(slot, vars);
      const release = () => releaseLease(deps, ctx.config, leased, { AUTOLOOP_MACHINE: vars.MACHINE });
      try {
        slot.launchId = randomUUID();
        result = refused ? { error: refused } : await deps.launch(slot, await promptFor(ctx, deps, slot, renderPrompt(text, vars), vars, preparedUnit), { ...slotEnv(ctx, slot, state, vars), AUTOLOOP_SESSION_ID: slot.launchId, AUTOLOOP_RESUMED: slot.resumes ?? '' });
      } catch (e) {
        await release();
        throw e;
      }
      if (result?.error) await release();
      if (gate.track && result.id) slot = { ...slot, finalReply: gate.track };
    } else if (action === 'recycle' || action === 'recycle-silent' || action === 'relaunch' || action === 'park') {
      const line = await afterRun(deps, ctx.config, slot, { AUTOLOOP_MACHINE: slotVars(ctx, slot, state).MACHINE });
      if (line) deps.log(line);
      // A session that ended handed a unit, whether it finished, went silent or idled on it (`park`).
      if ((action === 'recycle' || action === 'recycle-silent' || action === 'park' || (action === 'relaunch' && !obs.relaunch?.contextNote && obs.relaunch?.model === slot.run?.model && obs.relaunch?.effort === slot.run?.effort && (obs.relaunch?.provider ?? 'claude-code') === providerOf(slot.run) && obs.relaunch?.role === slot.run?.role)) && slot.unitKey && deps.branchTip) {
        const moved = progressed({ before: slot.unitTip, after: deps.branchTip(slot, slot.unitKey),
          plainDone: action === 'recycle' && !deps.forcedDone?.(slot) });
        const asked = !moved && action === 'recycle-silent' && askedAPerson(deps, slot);
        if (asked) deps.log(`slot ${slot.n}: ended-on-question on ${slot.unitKey}: ${asked.slice(0, 160)}`);
        const noted = noteEnd(stalls, slot.unitKey, moved, now, { immediate: Boolean(asked) });
        stalls = noted.stalls;
        if (noted.cooled) {
          deps.log(`slot ${slot.n}: ${slot.unitKey} ended ${STALL_SESSIONS} sessions in a row with no new commit, left out of the picks until ${new Date(stalls[slot.unitKey].until).toISOString()}`);
        }
      }
      slot = { ...slot, finalReply: undefined };
      deps.stop(slot.id, slot.run?.provider);
      deps.rm(slot.id, slot.run?.provider);
      if (action === 'recycle') deps.clearMarker(slot);
      // A request a recycle overtook must not restart or park the next session; each answers its own.
      deps.clearRelaunch(slot);
      deps.clearIdle(slot);
      if (action === 'relaunch') result = { run: obs.relaunch }; // claims and the done marker stay
    } else if (action === 'hold') {
      deps.stop(slot.id, slot.run?.provider);
      deps.rm(slot.id, slot.run?.provider);
      deps.hold?.(slot); // WIP commit, push and release; the marker goes last, so a failed hold is tried again
    } else if (action === 'pause') {
      deps.stop(slot.id, slot.run?.provider); // no `rm`: the conversation stays, as `stop` leaves it
      deps.onPause?.(slot); // the project's own leftovers (detached runs, servers), stopped by port and cwd
    } else if (action === 'stop') {
      deps.stop(slot.id, slot.run?.provider); // the conversation is kept, and so is the worktree with its changes
    } else if (action === 'setup') {
      const vars = slotVars(ctx, slot, state);
      const n = slot.n;
      deps.setup(slot, slotEnv(ctx, slot, state, vars)).then(
        (r) => setupResults.set(n, r),
        (e) => setupResults.set(n, { ok: false, error: String(e) }),
      );
    }
    // A stop or standby also ends the slot's detached runs and servers, once per halt: after its session is down,
    // so the session cannot restart them, and for a slot with no session at all. Leaving the halt clears the flag.
    if (stop || standby) {
      if (!slot.halted && !slot.disabled && slot.setup === 'done') {
        deps.onPause?.(slot);
        // The card's work goes to the remote and its lease is put down, for another computer to resume.
        const off = deps.handOff?.(slot);
        if (off?.key) deps.log(`slot ${slot.n}: ${off.ok ? `handed ${off.key} off (branch pushed)` : `kept ${off.key} here: ${off.reason}`}`);
        if (off?.ok) await releaseLease(deps, ctx.config, off.key, { AUTOLOOP_MACHINE: slotVars(ctx, slot, state).MACHINE });
        slot = { ...slot, halted: true };
      }
    } else if (slot.halted) slot = { ...slot, halted: false };
    if (action !== 'none') deps.log(`slot ${slot.n}: ${action}${result.id ? ` ${result.id}` : ''}${result.error ? ` (${result.error})` : ''}`);
    slot = transition(slot, action, result, ctx.config, now);
    const done = setupResults.get(slot.n);
    if (slot.setup === 'running' && done) {
      slot = done.ok ? { ...slot, setup: 'done' } : { ...slot, setup: 'failed', disabled: true, reason: done.error };
      deps.log(`slot ${slot.n}: setup ${done.ok ? 'done' : `failed (${done.error})`}`);
      setupResults.delete(slot.n);
    }
    return slot;
  }
  // A step that fails is retried next poll; a supervisor that dies leaves every slot unrecycled.
  guarded(deps, 'refresh', () => deps.refreshClaims(slots.filter((s) => s.id || s.setup === 'done').map((s) => s.n)), undefined);
  const liaison = guarded(deps, 'liaison', () => stepLiaison(ctx, state, slots, deps, now, stop), state.liaison ?? null);
  const switched = guarded(deps, 'remote', () => stepRemote(ctx, state, slots, deps, now, stop), {
    remote: state.remoteSwitch ?? null, standby: Boolean(state.standby),
  });
  const baseline = guarded(deps, 'baseline', () => stepBaseline(ctx, state, deps, now, stop), state.baseline ?? null);
  guarded(deps, 'grant', () => grantHeavy(heavy, slots, deps, now), undefined);
  const onIdle = guarded(deps, 'onIdle', () => stepOnIdle({ config: ctx.config, prev: state.onIdle ?? null, slots, launched, leaseLive: heavy.live, stop: stop || standby, now, deps }), state.onIdle ?? null);
  // Profiles: the lanes switch on what this poll's slots show (profiles.mjs); the next launches take them.
  const profiled = guarded(deps, 'profile', () => stepProfile(state, slots, now, ctx.config), { lanes: state.lanes ?? null, profile: state.profile ?? null, switched: null });
  if (profiled.switched) deps.log(profiled.switched);
  // A slot parked for want of review or planning work that now builds is woken: it has work at once.
  const woken = profiled.switched
    ? slots.map((s) => (!s.id && s.parkedUntil > now && builds({ lanes: profiled.lanes }, s) ? { ...s, parkedUntil: null } : s))
    : slots;
  const next = {
    ...state, slots: woken, onIdle, updatedAt: now, lanes: profiled.lanes, profile: profiled.profile, stopping: stop, stopReason: control.reason ?? null, liaison, baseline,
    remoteSwitch: switched.remote, standby: switched.standby,
    heavy: heavy.next,
    stalls,
    pause: heavy.active ? { slot: heavy.holderSlot, card: heavy.lease?.card ?? null, since: heavy.lease?.startedAt ?? now, renewedAt: heavy.lease?.renewedAt ?? now } : null,
  };
  try {
    deps.writeState(next);
  } catch (e) {
    deps.log(`state write failed: ${e.message}`); // the next poll writes it again
  }
  return next;
}

/** The heavy run's lease this poll, and whether the other slots pause for it. An expired lease is moved aside. */
function readHeavy(ctx, state, deps, now) {
  if (!deps.readLease || !heavyConfig(ctx.config).enabled) return { live: false, active: false, next: null };
  const lease = deps.readLease();
  const r = heavyStep(state.heavy ?? null, lease, ctx.config, now, lease ? deps.sample?.() : null);
  if (r.expired) {
    deps.expireLease(now);
    deps.log(`heavy run: lease ${lease.id} (slot ${lease.slot ?? '-'}) not renewed for ${lease.ttlSeconds} s, expired`);
  } else if (r.live && !state.heavy) {
    deps.log(`heavy run: lease ${lease.id} by slot ${lease.slot ?? 'the person'}${lease.card ? ` (card ${lease.card})` : ''}`);
  }
  return { ...r, lease };
}

/** The grant: written once no other slot has a session but a diverted (light) one, or at once when nobody is paused. */
function grantHeavy(heavy, slots, deps, now) {
  if (!heavy.live || !deps.writeGrant) return;
  const others = slots.filter((s) => String(s.n) !== String(heavy.holderSlot));
  if (!heavy.active || others.every((s) => !s.id || s.light)) deps.writeGrant(heavy.lease, now);
}

/**
 * The liaison, once a poll: with 2 or more slots it runs `liaison.command` every `pollSeconds` on
 * behalf of the lowest slot, never blocking the poll, and opens the URL an answer carries. A
 * failure or garbage is logged and decides nothing. Returns the state's `liaison`, or null.
 */
function stepLiaison(ctx, state, slots, deps, now, stop) {
  if (!enabled(ctx.config, slots)) return null;
  let last = state.liaison ?? null;
  if (liaisonResult) {
    const r = liaisonResult;
    liaisonResult = null;
    const answer = r.error ? null : parse(r.stdout);
    if (!answer) {
      const error = r.error ?? 'the command printed no valid line';
      deps.log(`liaison: ${error}`);
      last = { ...last, error };
    } else {
      last = { ...last, pending: answer.pending, summary: answer.summary, error: null };
      if (answer.open) {
        try {
          deps.openUrl(answer.open);
          deps.log(`liaison: opened Officium (${answer.pending} pending)`);
        } catch (e) {
          deps.log(`liaison: could not open the browser (${e.message})`);
        }
      }
    }
  }
  if (!stop && !state.standby && !liaisonRunning && due(last, ctx.config, now)) {
    const n = liaisonSlot(slots);
    if (n !== null) {
      const machine = `${state.machine}-loop-${n}`;
      last = { ...last, slot: n, at: now };
      liaisonRunning = true;
      deps.runLiaison(ctx.config.liaison.command, { AUTOLOOP_MACHINE: machine }).then(
        (r) => (liaisonResult = r),
        (e) => (liaisonResult = { error: String(e) }),
      ).finally(() => (liaisonRunning = false));
    }
  }
  return last;
}

/**
 * The remote switch, once a poll: it runs `remoteSwitch.command` every `pollSeconds` with the loop's state, never
 * blocking the poll, and applies the order the last run printed. A failure or garbage is logged and decides
 * nothing. Returns the state's `remoteSwitch` and whether the loop stands by now.
 */
function stepRemote(ctx, state, slots, deps, now, stop) {
  let standby = Boolean(state.standby);
  if (!remoteEnabled(ctx.config)) return { remote: null, standby };
  let last = state.remoteSwitch ?? null;
  const flight = flightOf(deps);
  if (flight.result) {
    const { result: r, report } = flight.result;
    flight.result = null;
    const order = r.error ? null : parseOrder(r.stdout);
    if (!order) {
      const error = r.error ?? 'the command printed no valid line';
      deps.log(`remote: ${error}`);
      last = { ...last, error };
    } else {
      acknowledgeReport(report);
      const after = standbyAfter(standby, order.command);
      if (after !== standby) deps.log(after ? `remote: stop${order.reason ? ` (${order.reason})` : ''}, standing by` : 'remote: start');
      standby = after;
      if (!stop) stepSweep(ctx, order.sweep, deps);
      last = { ...last, error: null, command: order.command };
      if (order.command === 'start') last = { ...last, stopReason: null, gate: null };
      if (order.command === 'stop') last = { ...last, stopReason: order.reason ?? null, gate: order.gate ?? null };
    }
  }
  if (!stop && !flight.running && dueRemote(last, ctx.config, now)) {
    last = { ...last, at: now };
    const report = pendingReport();
    const beat = deps.runLiaison(ctx.config.remoteSwitch.command, remoteEnv(state, standby, slots, ctx.config, report));
    flight.running = true;
    beat.then(
      (result) => (flight.result = { result, report }),
      (e) => (flight.result = { result: { error: String(e) }, report }),
    ).finally(() => (flight.running = false));
  }
  return { remote: last, standby };
}

export async function supervise(ctx, state, deps, template) {
  deps.log(`supervisor ${process.pid}: ${state.slots.length} slots, control branch ${state.target}`);
  for (;;) {
    try {
      state = await tick(ctx, state, deps, template);
    } catch (e) {
      // A poll that throws decides nothing and the next one runs: a supervisor that dies leaves
      // every slot unrecycled and every claim to go stale.
      deps.log(`poll failed, skipped: ${e.stack ?? e}`);
    }
    if (state.stopping && state.slots.every((s) => !s.id)) {
      await deps.settle?.();
      const end = { ...state, running: false };
      deps.writeState(end);
      deps.log(`stopped${state.stopReason ? `: ${state.stopReason}` : ''}`);
      return end;
    }
    await new Promise((r) => setTimeout(r, ctx.config.pollSeconds * 1000));
  }
}
