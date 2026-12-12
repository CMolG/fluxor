// A loop started with fewer slots than the last one leaves no blind spot. A claim whose slot this
// supervisor does not run is an orphan: nothing beats it, and until its TTL ran out nothing could take its card, and
// even then `begin` could not switch to its `wt/` branch, still checked out in the missing slot's worktree with that
// slot's uncommitted work. A slot that launches without a claim of its own adopts the oldest orphan before any new
// pick: the orphan's work is committed on its branch, its worktree is detached, and the claim is handed over, so the
// adopting session RESUMEs the card the way it resumes one of its own.

/** The claims whose slot is not one of `running`, oldest first. */
export function orphans(claims, running) {
  const live = new Set(running.map(String));
  return claims
    .filter((c) => /^\d+$/.test(c.slot) && !live.has(c.slot))
    .sort((a, b) => a.time - b.time || a.key.localeCompare(b.key));
}

/**
 * Frees the orphan's worktree for the adopter: its changes on its `wt/` branch are committed (new files too, so no work
 * stays behind) and the worktree is detached, so the branch can be switched to elsewhere. A merge in progress is left
 * alone, with the reason. A worktree on no `wt/` branch holds no card branch, so it needs no freeing: the adopter works
 * the card on its branch elsewhere, and the changes there stay untouched (on 2026-11-24 they were 551 test-run artifacts,
 * and refusing kept the card blocked all day). `git(args)` runs in that worktree.
 */
export function freeWorktree(git, { exists, key, from }) {
  if (!exists) return { ok: true };
  if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) return { ok: false, reason: 'a merge is in progress in its worktree' };
  const branch = git(['branch', '--show-current']).stdout.trim();
  const dirty = git(['status', '--porcelain']).stdout.trim() !== '';
  if (!/^wt\//.test(branch)) return dirty ? { ok: true, left: 'its worktree, on no wt/ branch, keeps its changes untouched' } : { ok: true };
  if (dirty) {
    git(['add', '-A']);
    const commit = git(['commit', '-q', '-m', `wip(${branch.slice(3) || key}): handed over from slot ${from}`]);
    if (commit.status !== 0) return { ok: false, reason: `its changes could not be committed (${commit.stderr.trim() || commit.stdout.trim()})` };
  }
  const detach = git(['switch', '-q', '--detach']);
  if (detach.status !== 0) return { ok: false, reason: `its worktree could not be detached (${detach.stderr.trim()})` };
  return { ok: true, committed: dirty, branch };
}

/**
 * The orphan `slot` adopts, or null: the oldest one whose worktree could be freed and whose claim was still the missing
 * slot's when it was handed over (a racer that took the card meanwhile keeps it).
 * deps: claims() lists every claim, free(orphan) frees its worktree, handOver(orphan) moves the claim, log(line).
 */
export function adopt(deps, slot, running) {
  for (const orphan of orphans(deps.claims(), running)) {
    const freed = deps.free(orphan);
    if (!freed.ok) {
      deps.log(`slot ${slot.n}: left ${orphan.key} with slot ${orphan.slot}, which this run does not start: ${freed.reason}`);
      continue;
    }
    if (!deps.handOver(orphan)) continue;
    const how = freed.committed ? ` (its changes committed on ${freed.branch})` : freed.left ? ` (${freed.left})` : '';
    deps.log(`slot ${slot.n}: adopted ${orphan.key} from slot ${orphan.slot}, which this run does not start${how}`);
    return orphan.key;
  }
  return null;
}
