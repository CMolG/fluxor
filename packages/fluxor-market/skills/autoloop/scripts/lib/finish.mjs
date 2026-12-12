// How a worker ends its session, by one of three markers the supervisor watches for. `done` ends
// a card: it frees the slot's claims and writes the done marker, and the next session starts clean.
// With the config's `doneCheck` (2026-11-03), `done` is refused while the card's unit still has work for this
// session (the tracker would hand it straight back): on 2026-11-03 two sweeps in a row ended after one commit, and
// each next session paid a start to go on. A forced exit names its reason from a closed list.
// `relaunch` keeps the card: it only asks for the same slot to restart on another model and effort,
// and the new session resumes the card through `RESUME`. `idle` says there was no card to take:
// the slot is parked, and a new session looks again once the retry is due.
import { mkdirSync, writeFileSync } from 'node:fs';
import * as claims from './claims.mjs';
import { EFFORTS, isRole, launchable } from './pick-run.mjs';
import { writeAtomic } from './supervisor.mjs';
import { TIERS } from './tiers.mjs';
import { dirty } from './tracked-changes.mjs';


/**
 * The exits a `done` may force past the gate: Claude Code killed the run it waited on twice (`run-killed`), the machine
 * cannot run what the unit needs and its wall is raised (`environment`), or the context is spent past compaction
 * (`context`). A closed list, so a habit cannot argue its way out (ADR 0031's send-back reasons are the model).
 */
export const FORCED = ['run-killed', 'environment', 'context'];

/**
 * The forced exits the gate does not ask about: neither says anything about the unit. `environment` says its wall is
 * raised, so the gate checks that: on 2026-11-24 ten sessions in a row forced it with no wall, the unit was handed
 * straight back each time, and two slots delivered nothing for two hours.
 */
const UNASKED = ['run-killed', 'context'];

/**
 * The card the supervisor handed this session (`AUTOLOOP_PICK`), unless another slot holds it now: a session that
 * claimed nothing is still answerable for it, or it ends the way it found it and the next session gets it again.
 */
function pickOf(h, slot) {
  const pick = h.pick?.trim();
  if (!pick) return null;
  return claims.list(h.claimsDir(), { ttlMs: h.ttlMs() }).some((c) => c.key === pick && c.slot !== slot) ? null : pick;
}

/**
 * The worktree's tracked changes, less those on the config's `syncOwned` paths: files the harness sync rewrites in
 * every worktree (fluxor-sync's `.codex/hooks.json`), which are this machine's state and never a card's work. Counting
 * them refused every `done` of 2026-11-24, and each session idled until the silence recycle.
 */
export { dirty };

/** `h` is what the CLI already has: {ctx, fail, slotId, claimsDir, ttlMs, state, opt, ask}. */
export function done(h) {
  const { ctx, fail, opt } = h;
  const forced = opt.forced;
  if (forced !== undefined && !FORCED.includes(forced)) fail(`--forced takes one of: ${FORCED.join(', ')}.`, 2);
  const branch = ctx.git(['branch', '--show-current']).stdout.trim();
  if (dirty(ctx.git, ctx.config.syncOwned)) fail('Uncommitted changes: commit (and publish) or discard them before `done`.');
  if (ctx.git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) fail('A merge is in progress: push it or `integrate <KEY> abort` first.');
  const { remote } = ctx.config;
  if (branch.startsWith('wt/')) {
    ctx.git(['fetch', '-q', remote, branch]);
    const unpublished = ctx.git(['rev-list', '--count', `${remote}/${branch}..HEAD`]);
    if (unpublished.status !== 0 || unpublished.stdout.trim() !== '0') fail(`${branch} has commits its reviewer cannot see: \`publish ${branch.slice(3)}\` first.`);
  }
  const slot = h.slotId();
  const held = claims.list(h.claimsDir(), { ttlMs: h.ttlMs() }).filter((c) => c.slot === slot).map((c) => c.key);
  const verdict = gate(h, held, forced, pickOf(h, slot));
  if (verdict.refused) fail(verdict.refused, 7);
  if (verdict.warning) console.error(verdict.warning);
  for (const key of held) claims.release(h.claimsDir(), key, { slot });
  // Park the worktree on the control branch's tip, so the next session in this slot finds
  // nothing to resume.
  const tgt = process.env.AUTOLOOP_TARGET || h.state()?.target;
  if (tgt) {
    ctx.git(['fetch', '-q', remote, tgt]);
    ctx.git(['switch', '--detach', `${remote}/${tgt}`]);
  }
  const marker = ctx.fs(`${ctx.root}/${ctx.config.doneMarker}`);
  mkdirSync(ctx.fs(`${ctx.root}/${ctx.config.doneMarker.split('/').slice(0, -1).join('/')}`), { recursive: true });
  writeFileSync(marker, `${new Date().toISOString()}${forced ? ` forced:${forced}` : ''}\n`);
  console.log(`done${forced ? ` (forced: ${forced})` : ''}: the supervisor recycles this session once the turn ends (${ctx.config.doneMarker}).`);
}

/** What a session does with a checkpoint it cannot build now, so the next session is not handed it again. */
const WALL = 'If it cannot be built now (its plan, a blocker or a decision says so), raise its wall once '
  + '(`cards.requestHuman`, `unblocks` naming the card: for a sweep the checkpoint, never the epic); the tracker then '
  + 'passes it, and goes on with the rest of the unit.';

/**
 * The done gate: the config's `doneCheck` command, asked once with the held keys (`AUTOLOOP_CARD`), or with the
 * session's `pick` when it holds none, prints ONE JSON line `{"open", "key", "reason"}`. `open: true` refuses the
 * `done`, unless it is forced by `run-killed` or `context`. A check that cannot answer never traps a session: the
 * `done` goes through with a warning.
 */
export function gate(h, held, forced, pick = null) {
  const command = h.ctx.config.doneCheck?.command;
  const keys = held.length ? held : [pick].filter(Boolean);
  if (!command || !keys.length || UNASKED.includes(forced)) return {};
  const answer = h.ask(command, { AUTOLOOP_CARD: keys.join(',') });
  if (!answer || typeof answer.open !== 'boolean') {
    return { warning: 'done: the doneCheck could not answer, so this `done` goes through unchecked.' };
  }
  if (!answer.open) return {};
  const key = answer.key ?? keys[0];
  const reason = answer.reason ?? 'the tracker would hand it straight back';
  if (!held.length) {
    return {
      refused: `You were handed ${key} and claimed nothing, and it still has work: ${reason}. Claim it and work it. `
        + `${WALL} A session that claimed nothing ends with \`idle\`, once its pick has nothing left for it.`,
    };
  }
  return {
    refused: `${key} still has work for this session: ${reason}. Keep working it; \`done\` ends a session once its `
      + `unit has left its phase (a sweep, once it names no checkpoint to build or only a person's answer is left). `
      + `${WALL} A forced exit names its reason: \`done --forced ${FORCED.join('|')}\`; \`environment\` only once `
      + 'that wall is raised.',
  };
}

/**
 * Writes the idle marker: this slot found no card to claim in the loop's phases. Refused while
 * the slot has anything to resume, which `done` finishes and an idle slot would leave stranded.
 */
export function idle(h) {
  const { ctx, fail, opt } = h;
  const slot = h.slotId();
  const mine = claims.list(h.claimsDir(), { ttlMs: h.ttlMs() }).filter((c) => c.slot === slot).map((c) => c.key);
  if (mine.length) fail(`This slot holds ${mine.join(', ')}: finish it and \`done\`, never idle on a card.`);
  const branch = ctx.git(['branch', '--show-current']).stdout.trim();
  if (branch.startsWith('wt/')) fail(`This worktree is on ${branch}: a card branch is finished and \`done\`, never left idle.`);
  if (dirty(ctx.git, ctx.config.syncOwned)) fail('Uncommitted changes: a slot with work in it is not idle.');
  if (ctx.git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) fail('A merge is in progress: push it or `integrate <KEY> abort` first.');
  // The card the supervisor handed out is not a reason to idle while it has work: the next session would get it again.
  const verdict = gate(h, [], undefined, pickOf(h, slot));
  if (verdict.refused) fail(verdict.refused, 7);
  writeAtomic(ctx.fs(`${ctx.root}/${ctx.config.idleMarker}`), { reason: opt.reason ?? null, at: new Date().toISOString() });
  console.log(`idle: the supervisor parks this slot for ${ctx.config.idleRetryMinutes} min once the turn ends, then a new session looks again; end it now.`);
}

/** Writes the relaunch marker. Claims, branch and the done marker stay exactly as they are. */
export function relaunch(h) {
  const { ctx, fail, opt } = h;
  const model = opt.model?.trim();
  if (!model) fail('relaunch --model <model> --effort <effort>: the model is missing.', 2);
  if (!EFFORTS.includes(opt.effort)) fail(`--effort must be one of ${EFFORTS.join(', ')} (got ${opt.effort ?? 'nothing'}).`, 2);
  if (opt.role !== undefined && !isRole(opt.role)) fail(`--role must be a role id (got ${opt.role}).`, 2);
  if (opt.tier !== undefined && !TIERS.includes(opt.tier)) fail(`--tier must be one of ${TIERS.join(', ')} (got ${opt.tier}).`, 2);
  // A session held to a tier cannot widen it: a relaunch from it names a tier no wider than its own. Only the
  // supervisor widens one, from the card's roles, so the guard and this refusal close the same way out.
  const heldTier = process.env.AUTOLOOP_TOOL_TIER;
  if (heldTier && (opt.tier === undefined || TIERS.indexOf(opt.tier) > TIERS.indexOf(heldTier))) {
    fail(`this session holds the tool tier ${heldTier}: relaunch --tier must name ${heldTier} or a narrower tier (got ${opt.tier ?? 'none'}).`, 2);
  }
  // a provider this machine does not launch is never relaunched onto (a silent substitution would run
  // the card on Claude Code): release the card and exclude it instead.
  if (opt.provider !== undefined && !launchable(ctx.config).includes(opt.provider)) {
    fail(`this machine does not launch the provider ${opt.provider} (launchable: ${launchable(ctx.config).join(', ')}): do not relaunch. Release the card (\`release <KEY>\`) and exclude it from the next ask.`, 2);
  }
  // With tiers off a tier alone is no reason to restart: the launch ignores it, so the session would only pay a start.
  const sameProvider = opt.provider === undefined || opt.provider === (process.env.AUTOLOOP_RUN_PROVIDER ?? 'claude-code');
  if (ctx.config.tiers?.enabled !== true && sameProvider && model === process.env.AUTOLOOP_RUN_MODEL && opt.effort === process.env.AUTOLOOP_RUN_EFFORT && (opt.role === undefined || opt.role === process.env.AUTOLOOP_RUN_ROLE)) {
    fail(`relaunch: this session already runs ${model}/${opt.effort}; tool tiers are off on this machine, so a tier alone is no relaunch. Do not end your turn: carry on with your card.`, 3);
  }
  const tier = opt.tier === undefined ? {} : { toolTier: opt.tier };
  const role = opt.role === undefined ? {} : { role: opt.role };
  writeAtomic(ctx.fs(`${ctx.root}/${ctx.config.relaunchMarker}`), { model, effort: opt.effort, ...role, ...tier, ...(opt.provider === undefined ? {} : { provider: opt.provider }), at: new Date().toISOString() });
  const held = opt.tier === undefined ? '' : ` with tier ${opt.tier}`;
  console.log(`relaunch: the supervisor restarts this slot on ${model} (effort ${opt.effort})${held} once the turn ends; end it now. The new session resumes this card.`);
}

/** A worker can replace its own working context without ending a card or changing its run. */
export function renewContext(h) {
  const { ctx, fail, opt, pick } = h;
  const note = opt.reason?.trim();
  const model = process.env.AUTOLOOP_RUN_MODEL, effort = process.env.AUTOLOOP_RUN_EFFORT;
  if (!ctx.config.contextEconomy || !pick || !model || !EFFORTS.includes(effort) || !note || note.length > 3000) {
    fail('renew-context requires an assigned worker and --reason with a working note of 1 to 3000 characters.', 2);
  }
  const role = process.env.AUTOLOOP_RUN_ROLE;
  const provider = process.env.AUTOLOOP_RUN_PROVIDER ?? 'claude-code';
  const toolTier = process.env.AUTOLOOP_TOOL_TIER;
  writeAtomic(ctx.fs(`${ctx.root}/${ctx.config.relaunchMarker}`), {
    model, effort, role, provider, toolTier, contextNote: { key: pick, role, provider, note }, at: new Date().toISOString(),
  });
  console.log('The next session will resume this card with your working note. End this turn.');
}
