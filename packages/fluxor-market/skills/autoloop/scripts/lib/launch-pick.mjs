// What one launch asks pickRun for, and what the slot then holds. A claim asks for its own card's run; any other slot
// asks for the first card no slot holds, with the cards just handed out and the stalled units left out (stalls.mjs).
//
// A claim resumes its unit before any exclusion applies, so a stalled unit the slot still claims was resumed session
// after session (2026-11-25: one epic sweep, cooled twice, resumed five times). Now a stalled claim resumes only when
// the pick has nothing else for the slot. With other work, the unit is set aside: its branch pushed, its claim held by
// no slot until the cooldown ends, so no other slot takes it either. A slot left with nothing takes back a unit set
// aside. A simulation of the loop picked the rule: releasing the claim instead let another slot's session take the
// unit and stall on it, and holding it aside with nothing else to do starved the slots.
import { commitAndPush } from './hand-off.mjs';
import { freeWorktree } from './orphans.mjs';
import { launchable, parseRun, releaseLease } from './pick-run.mjs';
import { overrideForMachine } from './routing-overrides.mjs';
import { readyPick } from './ready-pick.mjs';
import { stalled } from './stalls.mjs';

/**
 * Leaves a stalled unit's worktree with nothing behind: every change committed (new files too) on `wt/<key>`, the
 * branch pushed, then the worktree detached so another slot can check the branch out when it takes the unit back.
 * `git(args)` runs in the slot's worktree. `{ok: true}`, or `{ok: false, reason}` with the claim to stay the slot's.
 */
export function shelve(git, { key, remote, from }) {
  const pushed = commitAndPush(git, { key, remote, message: `wip(${key}): set aside on a stall cooldown` });
  if (!pushed.ok) return pushed;
  const freed = freeWorktree(git, { exists: true, key, from });
  return freed.ok ? { ok: true } : { ok: false, reason: freed.reason };
}

/**
 * pickRun once, retried past the cards whose provider this machine does not launch; a held card is not retried.
 * Every card refused for its provider is pushed to `refused` as `KEY (provider)`, so a launch with no card can say why.
 */
async function ask(ctx, deps, env, refused = [], releaseUnsupported) {
  const once = async () => overrideForMachine(ctx, deps, parseRun((await deps.runLiaison(ctx.config.pickRun.command, env))?.stdout));
  let picked = await once();
  for (let tries = 0; picked?.provider && !launchable(ctx.config).includes(picked.provider) && tries < 20; tries++) {
    refused.push(`${picked.card ?? env.AUTOLOOP_CARD ?? 'a card'} (${picked.provider})`);
    if (picked.card || env.AUTOLOOP_CARD) await releaseUnsupported?.(picked.card ?? env.AUTOLOOP_CARD);
    if (env.AUTOLOOP_CARD || !picked.card) return null;
    env.AUTOLOOP_EXCLUDE = [env.AUTOLOOP_EXCLUDE, picked.card].filter(Boolean).join(',');
    picked = await once();
  }
  if (picked?.provider && !launchable(ctx.config).includes(picked.provider)) {
    refused.push(`${picked.card ?? 'a card'} (${picked.provider})`);
    if (picked.card || env.AUTOLOOP_CARD) await releaseUnsupported?.(picked.card ?? env.AUTOLOOP_CARD);
    return null;
  }
  return picked;
}

/**
 * The run this launch starts on and the card the slot then holds: `{picked, claimed, refused}`; `refused` lists the cards
 * the pick offered that this machine has no launcher for, so a slot left with nothing says why instead of starting a
 * session of another provider with no card. `base` is the env every ask
 * carries (machine, phases); `stalls` and `now` say which units are cooling down.
 */
export async function pickFor(ctx, deps, slot, { base, handedOut, stalls, now, cards, handoffs }) {
  const cooled = stalled(stalls, now);
  const exclude = () => [...(deps.liveClaims?.() ?? []), ...handedOut, ...cooled].join(',');
  const claimed = deps.claimOf?.(slot) ?? null;
  if (cards || ctx.config.pickRun.readinessCommand || ctx.config.contextEconomy?.authorWindow?.handoffCommand) {
    return readyPick(ctx, deps, slot, { base, handedOut, cooled, cards, claimed, handoffs }, ask);
  }
  if (claimed && cooled.includes(claimed)) {
    const other = await ask(ctx, deps, { ...base, AUTOLOOP_EXCLUDE: exclude() });
    if (other?.card && deps.setAside?.(slot, claimed, stalls[claimed].until)) {
      deps.log(`slot ${slot.n}: set ${claimed} aside while it cools down (branch pushed), took ${other.card}`);
      return { picked: other, claimed: null };
    }
    deps.log(`slot ${slot.n}: ${claimed} is cooling down but stays: ${other?.card ? `the claim could not be set aside for ${other.card}` : 'no other card was answered'}`);
    if (other?.card) await releaseLease(deps, ctx.config, other.card, { AUTOLOOP_MACHINE: base.AUTOLOOP_MACHINE });
    // With nothing else to take, the slot waits out its retry instead of resuming the cooled unit
    // (2026-11-25: resumed at 16:27 and 16:32 after the 14:39 cooldown, each session ending on a question).
    return { picked: null, claimed, parked: true };
  }
  const refused = [];
  if (claimed) return { picked: await ask(ctx, deps, { ...base, AUTOLOOP_CARD: claimed }, refused), claimed, refused };
  const picked = await ask(ctx, deps, { ...base, AUTOLOOP_EXCLUDE: exclude() }, refused);
  if (picked?.card) return { picked, claimed: null, refused };
  const back = deps.takeBack?.(slot) ?? null;
  if (!back) return { picked, claimed: null, refused };
  deps.log(`slot ${slot.n}: nothing else to take, took ${back} back from aside`);
  return { picked: await ask(ctx, deps, { ...base, AUTOLOOP_CARD: back }, refused), claimed: back, refused };
}
