---
name: autoloop
description: Runs the backlog on its own with N Claude sessions in parallel, each on a different card in its own git worktree, all integrating into one control branch, with a supervisor that clears every session's context between cards. Use it when the user types `/autoloop` (`/autoloop 3`, `/autoloop --target <branch>`, `/autoloop status`, `/autoloop stop`), asks to "run the loop", "work the sprint on its own", "start N agents on the backlog", asks what the loop is doing, asks whether the loop improved, what a delivery costs, or to compare loop runs, models or construction modes, or wants it stopped; and inside a loop session, for claiming a card, publishing it, and integrating a reviewed card into the control branch.
---

# Autoloop: the backlog, worked in parallel

`backlog` says how ONE session works a card. This skill runs many of them at once without them
stepping on each other: a **supervisor** keeps N background sessions alive, one per **slot**; each
slot is a **git worktree**; each card is **claimed** by exactly one slot; every reviewed card is
**integrated** into one **control branch**, which a person merges into the main branch by hand.

```
/autoloop 3 ─► supervisor (no model, detached)
                 ├─ slot 1: ~/wt/loop-1 ─ claude -p    ─ claims PROJ-12 ─ wt/PROJ-12 ─┐ publish
                 ├─ slot 2: ~/wt/loop-2 ─ claude -p    ─ reviews PROJ-9 ──────────────┼─► merge + push
                 └─ slot 3: ~/wt/loop-3 ─ claude -p    ─ claims PROJ-14 ─ wt/PROJ-14 ─┘   control branch
```

**Why these pieces and not others.** Subagents cannot do it: a session cannot clear its own
context, and a card's work needs a fresh one. A slot's session is a detached `claude -p` child the launcher owns (`claude.background: true` keeps the `claude --bg`
session instead): `-p` waits for the session's own background tasks before it exits, a child that exits reads as `idle`,
and its start context is read from the cache, which a `--bg` job id in the system prompt prevented. Worktrees, because two
sessions in one tree share an index and a checkout. A claim, because the tracker accepts a second
session on a card an agent already works. One control branch, because the cards of a sprint are
reviewed against each other, not against a main branch that moves without them.


With `contextEconomy` enabled, a worker receives its assigned phase, up to nine ranked skill descriptions, the other authorized names and references to the original protocol and evidence. `worker-context.mjs skills sections <key>` lists the original headings. `skills show <key> --section "<heading>"` reads one section and `skills show <key>` reads the whole skill. The same CLI provides test receipts, original log ranges, working notes and a live token meter with cumulative fresh, cached, output and gross tokens. The worker can choose `renew-context --reason "<note>"` to resume the same card and role in a fresh session.

Codex workers can use `context-board.mjs` for exact schemas and focused card reads through their configured connector. Native Claude workers receive a searchable index and evidence receipts for broad Officium reads. An exact discovery filter and an explicit `cards.get` view return the original native response. A project can set `pickRun.readinessCommand` to recheck external dependencies before every launch. `start 4 --cards PROJ-1,PROJ-2` restricts admission and claims to those cards through review, while preserving other slot claims.

If the backlog config sets `officiumAccess: "isolated-agent"`, the backlog adapter routes every worker-initiated board operation through a fresh Haiku or Luna. The compact Codex reader takes one request on stdin and returns exact metadata, a bounded summary and a reference to the original. This routing also applies when the worker protocol names a native connector operation.

Set `contextEconomy.delivery` to true for selective loading on assigned single-card Codex runs.
The launcher supplies the verified `AUTOLOOP_CHECKPOINT` and sets `AUTOLOOP_DELIVERY=1`.
Compatible project hooks use the checkpoint for routing and keep path rules accessible by reference.
The phase, selected profile, required mods, board permissions, review and acceptance checks still apply.
Other clients, interactive profiles and epic sweeps keep their normal context. Omit the option for full loading.

For a local, single-file experiment, a controller with the complete authorized text can use
`worker-context.mjs proposal prepare`. Supply JSON on stdin with `target` (the caller's file identifier),
`source` (current contents), `guidance` (project instructions, selected role, required mods and constraints),
`task` (acceptance criteria) and optional `reference` (evidence or other read-only context).
For known regressions, `preserve` can name up to 32 short, unique source fragments (256 characters each)
that must still occur exactly once, such as a component tag or an existing test ID. This is a literal check.
Verify the actual behavior separately.
Keep the returned `digest` with the task. Send `prompt` to the selected profile in a tool-free turn.
Use `proposal check` with the same fields read again from the current state, the saved `digest`
and the parsed reply under `proposal`. A response contains only `edits`, an array of 1–18 literal
`before` and `after` pairs against the original. Each input string and the candidate are limited to 128 KiB.
Both commands operate on stdin and stdout. They never start a model or write the file. The result is
an unverified candidate. Check the base again before using it, run the usual checks and retain independent
review. Count every attempt. Use the ordinary author workflow for incomplete context, broader changes,
invalid proposals, changing inputs or failed checks.

An optional `contextEconomy.authorWindow` sets the original Codex planning model in `fromModel`, the author model in `model`, and the tracker batch command in `handoffCommand`. A lane that allows both Refine and To do may keep the same author through the verified plan and the build. Ordinary Refine sessions end after planning. After the plan move, `author-next <KEY> <version>` checks the current implementation role's provider, model, effort and tool tier, along with holds and human edits. When a project configures `pickRun.readinessCommand`, that command must approve the card before launch and again before the same author starts the build. Missing or changed authority returns the claim to the scheduler. Complex planning can relaunch on the original model. A fresh session reviews the original diff and test evidence. The backlog setting `officiumAccess` controls board access independently in every phase. On Officium the batch command is `node .harness/skills/autoloop/scripts/context-board.mjs handoff`. Other trackers and older servers can keep their existing readiness and separate sessions. `historyTokens` sets the optional Codex compaction target after the fixed prefix only for a run admitted to the combined author window. Ordinary runs and reviewers keep their client settings.

## Before the first call

1. **Read `.harness/config/autoloop.json`** (keys below; every one optional).
2. **The `backlog` skill must work in this session**: its MCP server connected. The workers use it
   for everything about cards; this skill never talks to the tracker itself.
3. The tool is `node <skill>/scripts/autoloop.mjs <command>` (the CLI below), run from the project.
   Node 18 or later, git, and `claude` on the PATH; `gh` for the spent check (without it, a spent
   branch is not detected and the check says so).
4. **This machine's tracker credential**, when the config names `pickRun`: `start` runs it once and
   exits 6 when it fails, naming why. Without it every session starts on `unknown` and relaunches
   (2026-11-03, a machine with no heartbeat token: a relaunch per session, and every resumed review
   misread). On Officium the credential is the heartbeat token: the backlog's `heartbeat.setup`, once
   per machine, then `start` again.

**A project in WSL, opened from Windows** (`\\wsl.localhost\<distro>\...`) is detected from the
path: git, `gh` and the setup command run inside the distro through `wsl.exe` (Windows git fails
on those paths), `claude` and the supervisor run natively on Windows with the UNC path as the cwd,
and the slot's variables reach WSL through `WSLENV`. Nothing to configure.

## `/autoloop`: what the person types

| Command | What to do |
| --- | --- |
| `/autoloop [n] [--target <branch>] [--phases <p,...>]` | Resolve the control branch (below). With neither `--target` nor `target` in the config, read the **active sprint** through the backlog and pass its number as `--sprint <n>`. Then `start [n] [--target <b> \| --sprint <n>] [--phases <p,...>]` and report the slots it printed. `n` defaults to `slots` in the config. |
| `/autoloop review` (or "only review", "a review pass", in any words) | The same, with `--phases review`: the workers take only cards in Review, never refine or build one, and park once none is left. `--phases` takes any of `review`, `ready`, `todo`, `refine`, comma-separated; `all` (the default) is the backlog's own pick order. A running loop is changed by `stop` and `start` again. |
| `/autoloop lanes build:4,review:8` (or "12 slots, 4 building", in any words) | The same `start`, with `--lanes`: each slot takes cards only in its lane's phases, the lanes filling the slots in order. `build` takes Ready and To do, `review` takes Review and Refine, `all` the backlog's order. With no slot count, `start` runs the lanes' sum, and the config's `lanes` apply when the person names none (`--lanes none` or `--phases` turns them off). A slot that reviews or plans costs a session and little else, so many of them fit on a machine where few builds do: the run queue below holds the builds and tests. |
| `/autoloop` with the config's `profiles` (or "unblock first, then build") | The same `start`, with no slot count, lanes or phases: the loop runs the config's two profiles, lane layouts the supervisor switches between from its own slots. It starts on the first (unblocking: many slots that review and plan) and moves to the second (implementing: many that build) once `profileSwitch.idleSlots` of the first's non-building slots are parked with nothing to take; it goes back once every non-building slot of the second has been at work for `profileSwitch.busyMinutes`. A switch is logged, and wakes a parked slot that now builds. `status` names the profile. In the Officium flow lab (`FlowSimLanesTest`), on a board of 6 Review, 100 To do and 33 Refine cards, twelve slots switching between 4+8 and 8+4 delivered 14% more approvals an hour than six slots on every phase with two tokens, and 51% more with three, switching once a run. |
| `/autoloop standby [n] [...]` (or "wait for the board", "start it from the tracker") | The same `start`, with `--standby`: the supervisor and its worktrees are up (a new worktree's `setup` runs at the first Start), no session is launched, and the loop waits for the tracker's Start (`remoteSwitch` in the config; without it `start` exits 2). |
| `/autoloop status` | `status`: the phases, and per slot its worktree, session id, state (`busy`/`idle`/`parked until`/setup/disabled and why), the card it holds and how many it finished. Add the board's view: the backlog's working cards. |
| `/autoloop stop` | `stop [--reason <text>]`. Every session is stopped within one poll; **nothing is removed**: worktrees and claims stay, conversations stay resumable. The next `start` resumes each slot where it was. **The cards are handed off**: once its session is down, each slot on a `wt/<KEY>` branch commits every change (`wip(<KEY>): handed off at a stop`), pushes the branch and puts the unit's lease down (`pickRun.releaseCommand`), so another computer of the same account resumes the card from the remote (`begin` checks out the published branch, and brings a local copy that is behind up to it). A merge in progress, or a commit a hook refuses, keeps the card here, logged as `kept <KEY> here: <reason>`. A standby does the same. A supervisor that was killed instead leaves its sessions running, and the next `start` adopts them rather than launching a second session into the same worktree. |

`start` exits 5 when the control branch is spent and 2 when it cannot be resolved; say why and ask,
never guess a branch. It exits 6 when the config's `pickRun` fails (see "Before the first call").

## The control branch

Where all the slots' reviewed work goes. Resolved in this order:

1. `--target <branch>`, the person's choice for this run;
2. `target` in the config, the person's standing choice;
3. else the active sprint's branch, `targetTemplate` with `{projectTag}` (the config's
   `projectTag`, else the backlog's key prefix in lower case) and `{sprint}`:
   `feat/cb-{projectTag}-sprint-{sprint}` by default ("cb" = control branch), in **rounds**: a sprint
   outlives its control branch's pull request, so the template's branch is the sprint's first round and
   `<branch>-<n>` its n-th. The rounds are every one that ever existed, the remote's heads plus the forge's pull requests (merged or
   not): a round number is never reused, even once its branch was deleted. The live round is the latest that
   has not merged and still has its branch; otherwise the next one is opened (2026-11-03: one sprint went
   through seven rounds named by hand). With the forge unreadable only the heads count, with a warning, and
   with no heads either nothing is opened (pass `--target <branch>`). `target --check --sprint` only
   reports the round; plain `target --sprint` and `start` create it on the remote.

Missing on the remote, it is created there from `<remote>/<baseBranch>`, as a remote ref only, so
no local branch can end up tracking the base branch. **Its pull request is merged into the main
branch by a person, never by the loop.** Once that pull request merges the branch is **spent**:
nothing more is integrated into it. Under the template, the workers move the loop on with
`target --sprint <n>`: the sprint's next round, or the next sprint's first; a branch the person chose stops
the loop, and the person names the next one. `target --check` also lists commits that reached the branch after its merge:
they are carried to the next one, never left behind.

## The worker protocol

Every worker gets `prompt.md` (this skill's), with the project's own notes appended from the
config's `prompt`, and its slot's values filled in. In short:

1. `target --check` first; a spent branch is never integrated into.
2. **Resume before picking**: `slot` says `RESUME` when this slot holds a claim, sits on a
   `wt/<KEY>` branch, has uncommitted changes or a merge in progress. A session that died, relaunched
   or was recycled while silent left it; the next one in the same slot finishes it, read as its unit
   (the tracker's unit read, `cards.unit` on Officium): a resumed epic is worked in its sweep's phase,
   never in the epic's own column, which says Action while its sweep waits for review (2026-11-03).
3. **Claim before taking**: `claim <KEY> [<KEY>...]` with the candidates in the backlog's pick order
   claims the first one free and prints it. That card, and no other, is the worker's; it marks a standalone card actively worked in the tracker at once. For an action sweep it keeps the epic
   claim and lease but marks only the authoritative checkpoint actively worked. On a tracker that leases units (Officium), right after it
   the worker runs the backlog skill's `officium-claim.mjs claim <KEY>`: exit 2 means another MACHINE
   holds that unit, so `release` it locally and take another; `done` and `idle` release the
   lease with `officium-claim.mjs release <KEY>`. Exit 1: all taken, get more candidates. The candidates
   come from the tracker's own pick, asked again with every refused key left out, never from a card
   search of the worker's: a search sees cards, not units, and split an epic's review card by card
   (2026-10-28). Under `--phases` the pick is asked for those phases only (the `{{PHASES}}` placeholder);
   a resumed card is finished whatever its phase. **Never released as it was found**: a card the
   worker cannot work for a reason in its own state gets its wall once (`requestHuman`, unblocking it)
   before it is released, because the pick hands an unchanged unit to the next session, and the next
   (2026-11-03: 33 sessions on two epics). **Nothing to claim**: `idle [--reason <text>]`
   ends the turn instead of `done` (refused while the slot holds a claim, a `wt/` branch, changes
   or a merge), and the supervisor parks the slot for `idleRetryMinutes`.
4. **Run on the card's model**: the tracker serves `runConfigs` (`{role: {model, effort}}`) on every card view. The session starts before it has a card, so when its model, effort or tool tier differs from the card's role, the worker runs `relaunch --model <m> --effort <e> --tier <t>` and ends its turn. The tier is the role's `toolTier` (`read`, `comment` or `write`), when the catalog names one: the tools the session may use, held by the launch (see "Tool tiers" below). The supervisor restarts the slot on that model (below); the claim stays held, so the new session resumes the same card through `RESUME`. Every card view also serves `mods` (`{role: [modId]}`): the worker reads each mod of its role with `mods.get` and follows it. A Refine card is planned, not built: its worker writes the action plan to the card and nothing to the tree. On a tracker with workflows, a Refine card with no `workflow` is first a workflow session: it writes the card's workflow (`cards.setWorkflow`) and nothing else, then ends, on the `workflow` cell rather than the matrix's. A card inside an epic takes its epic's workflow, written once for all the epic's cards, so its workflow session writes the epic's (or adds the part the card's category lacks) instead.
5. **Author** on `wt/<KEY>` (`begin`), every commit with the key; `publish` when it goes to review.
   **A sweep**: on a tracker that executes by epic, the pick can be an epic with a `sweep`. It is one
   unit: `begin <EPIC>`, then every checkpoint in the sweep's order in this one session, on the sweep's
   run (the same for all of them), with the tracker's checkpoint write between them and a commit per
   checkpoint; never a relaunch mid-epic, except a micro-sweep (`microSweep`). In that case the
   hook closes the session right after a checkpoint, and the next session resumes the same sweep.
   The checkpoint the sweep names `next` is always buildable: a
   sibling In Review was built on `wt/<EPIC>`, whatever that card's `blocked` says. A parked checkpoint is
   set aside until eligible again. A session never ends after one step while the epic has work it can still do: a checkpoint's comments are read
   before it is resumed, and one that waits on a person is asked once: its wall moves it to To do (the server does it when the wall is
   raised) and the sweep goes on; starting work on it moves it back to In progress. A sweep in review integrates `wt/<EPIC>` once and approves or sends back each of its
   cards. **In flight**: each checkpoint the sweep completes is also published as `publish <EPIC> --checkpoint <CARD>` (the ref `cp/<EPIC>/<CARD>`, a snapshot of `wt/<EPIC>`), and the pick can then be the unit `<EPIC>@review`, offered to a session that does not hold the epic: it covers only the epic's Review checkpoints, never its own sweep's.
   Before each sweep build step and commit, refresh `cards.unit`: continue only on its eligible In progress
   `sweep.next`. Resume lights that child immediately, even when no column transition is needed. A parked or
   stale child receives no more writes or commits. Stop its light, stash only its owned uncommitted paths
   separately, record that reference on the child, and do not apply it while building a sibling. Restore the
   saved paths only after the unit selects that child again. No eligible next ends the sweep. Status and time
   belong to the child; the epic retains the lease and aggregates progress.
6. **Reviewer = integrator**, never in the session that built the work: a review is a fresh session's
   reading of it, and another session of the same slot may give it (owner decision, 2026-10-28,
   by machine, a unit every slot had touched could never be reviewed). `integrate <KEY> merge` (it merges the
   published branch, and refuses a local ref with unpublished commits). Return conflicts to the
   author with the named files and `integration-failed`. Check the full merged card. A single
   `tests-missing-or-red` blocker can be repaired once, in a write-capable independent review,
   with `integrate <KEY> repair --reason tests-missing-or-red --patch <diff> -- <affected-test-command>`.
   Supply a unified diff in scratch. The limit is 3 files and 80 additions plus deletions.
   Preserve test expectations and the card's scope. The CLI measures the patch against the clean
   merge, checks protected paths and runs the tests. Record the original finding, changed files,
   counts, command and repair SHA. Recheck all criteria and affected checks, then
   `integrate <KEY> push` and `approve` with the scorecard. A protected hold awaits its existing
   decision. Return other refused repairs, failing checks and mixed findings with `sendBack`.
   A repaired push requires the verified commit and unchanged published branches. The author's
   published ref is retained for comparison. An ordinary green review follows its existing path.

   The enforced repair subset runs `node --test` with a nonempty TAP result: every test
   must pass, with no skipped, cancelled or pending cases. Wrappers and other runners return
   to the implementer until they have an execution-result adapter. Existing test files are
   immutable, including every Node-discovered JS/TS filename family. Explicit test inputs must be
   tracked test files or their directories. Unclassified inputs refuse. New tests use top-level
   Node assert equality calls with literal expectations. Indirect or
   unsupported expectations require the implementer. Publication requires a local bare remote's
   atomic ref transaction, which verifies the author ref and updates control together. Other
   transports refuse repaired publication. Local remotes with receive, transfer or extension
   configuration, receive hooks (including notification hooks), custom receive-pack commands or
   multiple push destinations also refuse. The guard checks policy again after client pre-push.
   A dry-run exercises only that client hook. It does not prove receive-side policy.
   Ordinary reviews retain their existing push path.

   **An in-flight review** (`<EPIC>@review`, no `wt/` branch: `begin` only parks on the control branch's tip): `integrate <EPIC>@review merge --upto <CARD>` merges the published checkpoints up to `<CARD>`, in sweep order, and `<CARD>` is the last one before the first checkpoint it sends back, so a send-back never merges what was built after it; `push` then deletes the `cp/` refs the control branch contains. The sweep's own session reads a send-back as rework.
7. `done` last: frees the slot's claims, parks the worktree on the control branch's tip, and writes
   the done marker. A workflow session ends with its card still in Refine: that is its phase's end. The supervisor recycles the session when its turn ends.
   With the config's `doneCheck`, `done` is **refused** (exit 7) while the tracker says the held unit still has
   work for the session, which it would hand straight back to the next one: a sweep that names a checkpoint to
   build, a card still In progress that nothing holds back. A model's habit of stopping after a commit is not
   fixed by the prompt alone (2026-11-03: two sweeps in a row ended after one commit, and each next session paid
   a start to go on; Haiku had done the same before). `done --forced run-killed|context` is the closed list of
   exits past it; `--forced environment` says the unit's wall is raised, so the gate still asks, and refuses it
   while the unit has work. A check that cannot answer lets the `done` through with a warning.
   A session that claimed nothing answers for the unit the supervisor handed it (`AUTOLOOP_PICK`): `done` and
   `idle` are refused while that unit has work, unless another slot holds it now. The refusal names the way out
   for a checkpoint that cannot be built now: its wall (`cards.requestHuman`), after which the tracker passes it
   (2026-11-24: ten sessions in a row claimed nothing, raised no wall and ended, and two slots delivered nothing
   for two hours).


**Sprint placement before work:** after a successful claim and immediately before starting or resuming
any concrete card, read its current sprint membership and the active sprint. Apply this in every phase,
including held claims, machine/account-resumed cards, fresh and fallback picks, beyond-sprint picks,
and every action or review checkpoint, including in-flight `@review`. Resolve the concrete child key,
never the epic or review unit key. Recheck after interruption or compaction. With no active sprint,
proceed normally. If membership already matches, skip the write and preserve rank. Otherwise use
`cards.setSprint` with the card's current `expectedVersion` and omit `position` to append it.
On a version conflict or sprint rollover, re-read the card and active sprint before retrying.
If placement fails or ownership is lost, do not start the card. A retry after placement keeps its rank.
Candidate reads and refused claims move nothing. Leave unstarted siblings in their own sprints.

## The supervisor

`start` launches it detached (`<git common dir>/autoloop/supervisor.log`); it outlives the session
that ran `/autoloop`. Every `pollSeconds` it reads `claude agents --json` and, per slot:

| Seen | It does |
| --- | --- |
| no session, no claim of its own, and a claim held by a slot this run does not start (a loop started with fewer slots than the last) | adopt it before any new pick, oldest first: the missing slot's changes on its `wt/` branch are committed (`wip(<KEY>): handed over from slot <n>`) and its worktree is detached, so the branch is free; the claim moves to this slot under the key's takeover lock and the launch asks for that card's run, so the session RESUMEs it. A merge in progress there leaves the claim where it is, with the reason in the log. A worktree on no `wt/` branch holds no card branch, so its claim is adopted at once and its changes stay there untouched (logged as `its worktree, on no wt/ branch, keeps its changes untouched`). Never on a light launch |
| no session | `claude -p` as a detached child (`claude --bg` with `claude.background: true`) in the slot's worktree, with the rendered prompt (read again for every launch) and the slot's variables; a parked slot waits until its `parkedUntil` |
| idle marker and `idle` | park: `claude stop`, `claude rm`, marker removed; no session until `idleRetryMinutes` have passed, then a new one looks for a card again. A done marker wins over an idle marker, and an idle marker over a relaunch marker |
| done marker and `idle` | recycle: `claude stop`, `claude rm`, marker removed; a new session next poll |
| done marker and `busy` | waits while the transcript is still written (a `Stop` hook sent the session back to work); recycles after `doneGraceSeconds` of silence, since an armed Monitor keeps a finished session `busy` |
| relaunch marker and `idle` | relaunch: `claude stop`, `claude rm`, marker removed; the claims and the done marker are untouched, `cards` does not grow, and the slot's `run` becomes the marker's `{model, effort, toolTier}` (the tier when the marker names one; a marker with a tier this skill does not know is no relaunch). The next session launches with `--model` and `--effort` after `claude.args`, and with the tier's tools held back. `run` outlives later recycles, so the next card of the same phase needs no relaunch. A done marker wins over a relaunch marker |
| the turn ended with no marker, no background task the transcript shows still running (a command run or moved to the background, a monitor, with no finished notice), and no transcript write for `endedTurnSeconds` | recycle as silent: nothing can wake that session. The claim stays. Over a week of loop transcripts every session woken more than 3 minutes after its turn had such a task running, and the sessions with none held their slot the full `idleMinutes` for nothing |
| no transcript write for `idleMinutes` | recycle, marker or not: nobody is working there. The claim stays, so the next session resumes the card |
| two sessions in a row on one unit ended (recycled, silent, or parked by `idle`) with its `wt/<KEY>` tip where it was and no plain `done` (a forced exit, or none) | stall: the unit is left out of every slot's pick (`AUTOLOOP_EXCLUDE`) for 4 hours, logged as `<KEY> ended 2 sessions in a row with no new commit, left out of the picks until <time>`. A commit on the branch or a plain `done` resets the count. A slot that still claims the unit sets it aside when the pick has another card for it: every change is committed on `wt/<KEY>` (new files too), the branch is pushed, the worktree is detached so another slot can check the branch out, and the claim is held by no slot until the cooldown ends, so no slot takes it. A commit, push or detach that fails keeps the claim the slot's (`kept <KEY>: <reason>`). It is logged as `set <KEY> aside while it cools down (branch pushed), took <CARD>`. With nothing else to take, the slot resumes it, and a slot the pick has nothing for takes back a unit set aside (`took <KEY> back from aside`). A backstop: a session's own fallback can still take the unit, so the fix for a checkpoint that cannot be built is its wall, which the done gate enforces (below). In the Officium flow lab it frees the slots for other work and turns no flow red or slower (`FlowSimStallTest`) |
| gone within `startTimeoutSeconds` of its launch, or never seen | a failed start; `maxFailedStarts` in a row disables the slot, with the reason in `status` |
| a heavy run holds the machine (a live `heavy-run/lease.json`) and this is not the holder's slot | pause: once the slot is idle, at a git safe point (no `index.lock`, merge, rebase or cherry-pick in progress) or `heavyRun.safePointSeconds` have passed, `claude stop` (not `rm`) and the config's `heavyRun.onPause` command; the claim, worktree and conversation stay. When the lease is gone, the paused session is removed and the next launch resumes its card. The holder's slot is never recycled as silent while its lease is live |
| a heavy run holds the machine, this is not the holder's slot, `heavyRun.divert.phases` names a phase the loop runs, and the slot has no session and nothing of its own to resume in its tree (a clean worktree off any `wt/` branch, no merge) and either no claim or a claim on a card whose unit is in one of those phases (asked once per lease from `doneCheck.command`, which prints the unit's `phase`) | divert: launch a **light** session whose pick is held to those phases, with `AUTOLOOP_LIGHT=1` and the `{{LIGHT}}` line telling it to write only to the tracker (no build, test, server or tree change). The lease never pauses a light session and its grant does not wait for one; its relaunches stay light; it finishes its card after the lease ends. A slot with a claim or work to resume pauses as above |
| a stop request | `claude stop` on every session (not `rm`), then `heavyRun.onPause.command` once per slot (also a slot with no session), then it exits |
| standby | `claude stop` on every session (not `rm`), as a stop request (`onPause.command` included, once per halt), but the supervisor stays: the slots launch again when the remote switch says start |

**The remote switch** (`remoteSwitch` in the config) lets the tracker start and stop the loop. Every
`pollSeconds` (20; in practice the first poll after it, so every 30 s with the default 15 s poll) the supervisor runs its `command`, without a session or a model, with
`AUTOLOOP_STATE` `running` or `idle` (standing by); the command reports that state to the tracker
and prints back the order the board queued: `start` leaves standby, `stop` enters it. A loop that
stops beating shows offline there. A failing or garbled run is logged and decides nothing; `status`
shows `standby` and the last beat. Only a local `stop` ends the supervisor.
The order may carry a `reason` (and a `gate` object: `branch`, `compareUrl`, `wallCard`): a tracker can stop the
loop with one, for example an integration gate asking a person to merge the control branch. The supervisor logs
it, keeps it in its state until the next `start`, and `status` prints it as `Stopped by the tracker: ...`; the
person restarts the loop after acting.
With `remoteSwitch.sweepCommand` set, the beat advertises `systema.sweep` and accepts an order with
`sweep` (`{requestId, branch}`). The supervisor continues beating while `autoloop.mjs sweep-run`
holds a run-queue token and a dedicated checkout. The runner fetches the requested branch and
passes its remote commit as `--tip <sha>`. Setup and Systema inherit the queue's CPU mask where
`taskset` is available.

The sweep limit includes queue wait (1–55 minutes, default 50). The next beat sends `running`
when the supervisor accepts the request and `failed` when it times out, exits unsuccessfully or
returns no valid verdict. The supervisor retries a report with the same request ID until a
heartbeat succeeds. On timeout, the runner cancels queue admission or sends TERM to the workload,
followed by KILL if necessary. The POSIX runner owns the deadline and holds both leases until
inspection confirms the workload has stopped. The owner rejects incomplete rows and diagnostics
on standard error, even when the inspector exits successfully, and retries while renewing both
leases. If writing the cancel marker fails, the supervisor still reports the timeout and the owner
enforces its deadline. Under WSL this owner runs inside the distro and can
clean up after the Windows launcher exits. Systema's verdict POST completes a successful sweep on
the board.

It also refreshes its slots' claims every poll; a claim older than `claimTtlMinutes` has no live
supervisor behind it and another slot may take it over (one taker at a time, under a lock, so a
stale claim has exactly one new owner). A new worktree runs the config's `setup` (dependencies)
before its first session, without holding up the other slots.

**A poll that fails decides nothing**, and the next one runs: `claude agents` output that is no
session list (an update notice alone, say) makes that poll's sessions unknown, and an error in one
slot keeps that slot as it was without losing what the others did. Each is a line in the log.

**The prompt's `{{MODEL}}`, `{{EFFORT}}` and `{{TIER}}`** are the slot's `run`, or `unknown` before its first relaunch, so a worker can tell whether it already runs what its card asks for.

## Tool tiers

A role declares the most its session may do with its tools (`toolTier`: `read` reads the tree and the board, `comment` also runs the project's declared checks and this CLI, `write` is the session as it is). With `tiers.enabled` true in the config, the supervisor launches a `read` or `comment` session without `Edit`, `Write`, `NotebookEdit` and `PowerShell` (`--disallowedTools`), with `AUTOLOOP_TOOL_TIER` in its environment. The project's guard hook reads that variable and holds the shell: default-deny, a command passes only when every part of it is allowed by the tier, and a redirect writes only to the declared `scratch` and `outputs` directories. A `write` session, a run with no tier, and any session with tiers switched off launch exactly as before. With tiers off the prompt's `{{TIER}}` reads `off`, the run check in step 4 compares model and effort only, and `relaunch` refuses (exit 3, no marker) a restart onto the run the session already has, the slot's run read from `AUTOLOOP_RUN_MODEL` and `AUTOLOOP_RUN_EFFORT`. The guard closes the tool surface; it does not sandbox a command the tier allows, which can still write by its own behaviour. `{{PHASES}}` is `start`'s `--phases` (`all` without it), and `{{IDLE_RETRY}}` the config's `idleRetryMinutes`.

**The slot's environment**: `AUTOLOOP_SLOT`, `AUTOLOOP_SLOTS`, `AUTOLOOP_TARGET`,
`AUTOLOOP_MACHINE` (`<machine>-loop-<n>`, so the tracker lists the slot's own resumable cards first), and
`AUTOLOOP_PORT_OFFSET` (`n × portOffsetStep`), plus the config's `env` with `{{MACHINE}}`-style
placeholders filled. They are passed in a per-slot settings file (`claude --settings`), never
through the launching process: a `--bg` session is hosted by Claude Code's background
daemon and inherits the daemon's environment, which is whichever launch started it. And the tool
derives the slot from the worktree's own name (`<worktreePrefix><n>`), refusing a variable that
disagrees, so two slots can never share claims.

## Long sessions: compaction, and the prompt's prefix

A sweep can outgrow the context a model works well in. Claude Code compacts a session itself when it
reaches its auto-compact window, keeping the session, its system prompt and its run: give the slots a
window with `claude.args` (`--autocompact 200k`, say). Nothing is lost to it, because every
checkpoint ends in a commit and a tracker write, and the worker re-reads the epic and `git log` after
one. The skill adds no compaction of its own: a session cannot clear its own context, and relaunching
would pay the start context again. The prompt keeps what changes per session (the picked card, model,
effort and tier) in its last section, after the project's notes, so consecutive sessions of a slot
share the rest of the prefix.

## Shared resources: what a project must do

Parallel slots share a machine. What collides, and how a project avoids it:

- **Ports.** Every fixed port a test server binds adds `AUTOLOOP_PORT_OFFSET` (0 outside the loop).
- **CPU.** Test runners divide their default worker count by `AUTOLOOP_SLOTS`.
- **One-at-a-time heavy jobs** (a full attestation run): the machine-wide heavy-run lease. The holder
  makes the directory `<git common dir>/autoloop/heavy-run/` (atomic `mkdir`) with a `lease.json`
  (`id, pid, host, slot, card, command, startedAt, renewedAt, ttlSeconds`) and renews it every TTL/4;
  the supervisor pauses every other slot, writes `grant.json` once none has a session, and resumes
  them the poll after the lease is released. A holder that dies stops renewing, and the supervisor
  expires the lease within `ttlSeconds` plus one poll. The CLI is
  `autoloop.mjs heavy run [--card KEY] -- <command>` (and `heavy status`); a project's own runner may
  write the same files. With no live supervisor (its `state.json` older than three polls) the grant is
  immediate, and a grant that does not come within `heavyRun.grantWaitSeconds` is logged and the run starts anyway.
- **Builds and tests at once: the run queue**. In a slot, `autoloop.mjs queue run [--card KEY] -- <command>`
  runs the command holding one of `runQueue.size` machine-wide tokens (default 1), each a directory under
  `<git common dir>/autoloop/run-queue/` taken with `mkdir`, with a `lease.json` its holder renews; a dead holder's
  token lapses within `ttlSeconds` and the next asker clears it. With `runQueue.minFreeGb`, a run that has a token
  gives the token back while available memory is below the floor, then retries. The run carries
  `AUTOLOOP_RUN_TOKEN`, so a queued command that queues again runs at once, and `AUTOLOOP_RUN_SHARE` (the queue's size),
  so a test runner divides the machine among the tokens, not among every slot. With `runQueue.cpus` (a core count, or a
  percentage such as `"50%"`), each held run on Linux uses `taskset -c` to select the highest-numbered CPUs in its
  inherited affinity mask. Node's `availableParallelism()`, Vitest, and the JVM size themselves to the resulting
  mask. The queue keeps the inherited mask if the cap is unset, zero, or at least the available CPU count, or if
  the command's PATH cannot resolve `taskset`. Outside Linux the CPU cap has no effect. Outside a slot, or with
  `runQueue.enabled: false`, the command runs at once. A project wraps its own test runner and long-run helper in it,
  and its prompt routes every other build or test through it. `queue status` shows the holders. In the Officium flow
  lab (`FlowSimLanesTest`), one token cost about 40% of the approvals an hour of six slots with no queue; two tokens and four
  building slots of twelve delivered as much, with at most two heavy runs at once instead of six.
- **Memory admission.** A session needs at least `admission.minFreeGb` GiB of available host memory.
  A slot that builds also needs `admission.buildFreeGb`. The supervisor logs `held back` and retries.
  On macOS, the supervisor and run queue count free and pageable file-backed memory under normal pressure.
  Elevated pressure gives them zero headroom. If the kernel counters are unavailable, they use the native
  free-memory reading. Other hosts use their native free-memory reading.
- **Conflicts git does not see**: migration ids or sequence numbers two cards pick at once,
  generated baselines and lockfiles (regenerate, never hand-merge). The project's prompt names them.

## Measuring the loop: compare execution points

`autoloop.mjs metrics [--from yyyy-mm-dd] [--to yyyy-mm-dd] [--transcripts <dir>]... [--json]` reads the slots'
Claude Code transcripts on this machine (they never leave it) and prints, per **cell** (model/effort) and
**construction mode** (an epic's sweep, or a card built alone): spend by kind of session, $ per delivery, delivery
speed, first-review approval, review sessions and relaunch routes. Costs are Claude Code's list-price estimate.

**The rule: compare execution points, never periods.** A cost per card changes with the model, the effort, the mode
and the mix of cards, so a before/after of two weeks proves nothing. Compare rows of the SAME cell and mode over the
SAME period, and say how many deliveries stand behind each row. Every tracker fact (what a delivery, a send-back or an
approval is) comes from the metrics adapter; the core knows only sessions and costs.

## Configuration: `.harness/config/autoloop.json`

`config.schema.json` is the schema, `config.example.json` an example.

| Key | Default | Meaning |
| --- | --- | --- |
| `slots` / `maxSlots` | `2` / `6` | Slots when `/autoloop` names none; the most it accepts. |
| `lanes` | none | `[{name, slots, phases?}]`: each slot's phases, in order (`build`: ready, todo; `review`: review, refine; `all`). The prompt's `{{PHASES}}` and the pick are the slot's lane's; the session carries `AUTOLOOP_LANE`. |
| `profiles` / `profileSwitch` | none / `{idleSlots: 2, busyMinutes: 30}` | Two lane layouts and the switch between them (above). |
| `runQueue` | `{enabled: true, size: 1, ttlSeconds: 120, minFreeGb: 0}` | The machine-wide run queue for builds and tests ("Shared resources"). |
| `admission` | `{minFreeGb: 0, buildFreeGb: 0}` | Available host memory in GiB for any session and for a building slot. |
| `target` | none | The control branch the person chose (wins over the template). |
| `targetTemplate` | `feat/cb-{projectTag}-sprint-{sprint}` | The sprint's control branch. |
| `projectTag` | the backlog's key prefix, lower case | `{projectTag}` in the template. |
| `remote` / `baseBranch` | `origin` / `main` | Where branches live; what a new control branch starts from. |
| `worktreeRoot` / `worktreePrefix` | `~/wt` / `loop-` | Slot worktrees: `~/wt/loop-1`... (`~` is the git side's home). `metrics` also names the slots' transcript folders from them. |
| `metrics` | none | `{adapter}`: the tracker's metrics adapter, a path from the project root. Absent: the backlog skill's `scripts/<provider>-metrics.mjs`, by the backlog config's provider; with neither, `metrics` exits 2. |
| `setup` | detected | Shell command run once in a new worktree (e.g. installing dependencies). Absent: taken from the lockfile at the root (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`/`bun.lockb`, in that order), none without one; `status` prints it. `""` turns it off. |
| `prompt` | none | Project notes appended to the worker prompt (path from the project root). |
| `machineName` | `hostname` | `hostname`, `env:VAR` or a literal; each slot is `<it>-loop-<n>`. |
| `env` | `{}` | Extra variables for every worker; values may use the prompt placeholders. |
| `idleMinutes` / `doneGraceSeconds` / `endedTurnSeconds` / `pollSeconds` / `startTimeoutSeconds` / `maxFailedStarts` | `30` / `120` / `180` / `15` / `120` / `3` | The supervisor's clock. |
| `heavyRun` | `{enabled: true, pause: "always", ttlSeconds: 120, safePointSeconds: 120, grantWaitSeconds: safePointSeconds + 2 polls, saturation: {cpuPercent: 90, freeMemoryGb: 2, samples: 2}, onPause: none, divert: none}` | The heavy-run lease. `pause: "on-saturation"` pauses the others only after `samples` consecutive polls over a threshold, and then until the lease ends. `onPause.command` runs after each pause, and once per slot on a stop or standby, with `AUTOLOOP_SLOT` and `AUTOLOOP_WORKTREE` (stop that worktree's background servers); it never runs for the holder's own slot, and a person's run (no slot) is started outside every slot worktree, so a command that stops servers by worktree cwd never reaches it. The board shows the pause beside the loop (`AUTOLOOP_PAUSE` on the remote-switch beat). `divert.phases` (for example `["refine"]`) keeps the slots with nothing to resume working on tracker-only phases instead of pausing them, narrowed to the loop's `--phases`; without it every other slot pauses. `enabled: false` ignores the lease: the rollback. |
| `onIdle` | `none` | `{command, cooldownMinutes: 60}`. When every slot is parked (no session), no heavy-run lease is live and the loop is not stopping, the supervisor starts `command` detached (at most once per cooldown). It is stopped (process group `SIGTERM`) the moment any slot launches or a lease goes live; the command also gates itself on `state.json`. Idle work, never a card's: the project's proof audit. |
| `claimTtlMinutes` | `15` | Age at which an unrefreshed claim may be taken over. |
| `portOffsetStep` | `100` | `AUTOLOOP_PORT_OFFSET` = slot × this. |
| `doneMarker` | `.claude/autoloop.done` | What `done` writes in the worktree. |
| `relaunchMarker` | `.claude/autoloop.relaunch` | What `relaunch` writes in the worktree (`{model, effort, at}`). |
| `idleMarker` / `idleRetryMinutes` | `.claude/autoloop.idle` / `30` | What `idle` writes in the worktree (`{reason, at}`); how long a parked slot waits before a new session looks again. |
| `syncOwned` | `[".codex/hooks.json"]` | Exact tracked paths the harness sync rewrites in every worktree. `slot`, `begin`, `done`, `idle` and `integrate merge/push/abort` ignore unstaged rewrites; branch preparation and integration restore them from the index before switching or merging. Staged edits and other tracked changes remain protected. An unstaged regular `CLAUDE.md` at any depth containing exactly its indexed symlink target is also machine state; a staged or changed pointer remains protected, even when listed in `syncOwned`. Nothing stages or commits machine state. |
| `claude` | `{"command": "claude", "args": ["--dangerously-skip-permissions"]}` | The claude-code launcher's command and arguments: how a worker is launched (`-p`, or `--bg` with `background: true`, and its name are added). `background` (default false) keeps the `--bg` launcher as the rollback; the per-session values are in `slot-N.session.json`, printed by `autoloop.mjs slot`, so the prompt is identical at every start. Every call to the agent CLI goes through the launcher of the run's provider (`scripts/lib/launchers/`); a run naming a provider with no launcher fails its start, never launching on Claude Code. |
| `liaison` | none | `{command, pollSeconds = 60}`. With 2 or more slots the supervisor itself (no session, no model, no tokens) runs `command` every `pollSeconds`, from the project root with `AUTOLOOP_MACHINE` set to the lowest enabled slot's machine, and a 30 s timeout. It prints ONE JSON line, `{pending, open, summary}`; a non-null `open` (http(s) only) is opened in the person's default browser on this machine (Windows `rundll32 url.dll,FileProtocolHandler`, macOS `open`, WSL `explorer.exe`, Linux `xdg-open`, never through a shell). A failing or garbled run is logged and decides nothing. `status` shows its last result. With one slot, or without it, there is no liaison. It never runs in standby (the board's Stop), and the server shows a summons only while an autoloop of the account is running on the project (`no_autoloop`; a round closes with `autoloop_stopped`). |
| `launchableProviders` | `["claude-code"]` | The providers this machine's loop starts a session on. A run whose cell names another provider (`"provider"` in the `pickRun` line, absent = `claude-code`) is never started or relaunched here: the supervisor excludes that card and asks for the next, and `relaunch --provider <p>` is refused (exit 2); a session holding such a card releases it. Declare a provider only once the launcher can start it. When the pick offers only cards of such providers, or a held or reclaimed claim needs one, the slot starts no session: it logs `no work processed: no launcher for KEY (provider)`, puts those cards' leases down and parks for `idleRetryMinutes`, and `status` prints the reason next to `parked until`. A held or reclaimed claim stays with the slot for the next retry. |
| `codex` | `{"command": "codex", "args": [], "local": {"args": []}}` | The `codex` and `local` launchers: a slot's session is a detached `codex exec --json -C <worktree> -o <reply> --dangerously-bypass-approvals-and-sandbox` child, built on the same child process as Claude's, so it is busy while the process lives and idle once it exits at turn end; the done markers are plain files any provider writes. `args` goes before the run's `-m <model>` and, for `codex`, `-c model_reasoning_effort=<low|medium|high>` (another effort is a failed start naming them); `local.args` is the extra arguments of provider `local` (a local model through the same CLI, no effort flag). The stream is `slot-N.codex.<runId>.jsonl` in the state dir and the reply `slot-N.reply.<runId>.txt` under the OS temp dir, in a folder keyed by the state dir, because `codex -o` refuses a UNC path and a WSL tree's state dir is one on Windows (the previous run's are removed at the next launch); the stream's mtime is the activity. Every child names its `provider` in `slot-N.child.json`, and the supervisor lists the sessions of each provider in `launchableProviders` through that provider's own launcher, so a Codex child reads busy while its process lives instead of idle for want of a Claude transcript. A Codex child's usage is read from its rollout (`~/.codex/sessions/.../rollout-*-<thread>.jsonl`, found from the `thread.started` line of its stream), which is also the `transcript_path` its Stop hook gets, so `usageRecovery` reports it under its thread id. Codex runs a worktree's repo hooks only once the project is trusted and its hooks are trusted: give `codex.args` `["--trust", "--dangerously-bypass-hook-trust"]` (`--trust` saves the worktree's trust in `~/.codex/config.toml`) for projects that have approved these hooks. Without that trust, the configured supervisor can still reconcile retained rollouts on exit. **Codex starts only at the `write` tier**: its hooks fail open on a native Windows install, so a lower tier cannot be held, and a start below `write` fails naming why, never launching without the hold. Provider `local` carries `postsFinalReply: true` and `result(id)` returns `{replyFile, streamFile, exitCode, killed}`, so it needs `finalReply.command`; `codex` posts its own reply. Both stay out of `launchableProviders` until a machine lists them. |
| `pickRun` | none | `{command}`: before each launch the supervisor itself runs `command` from the project root with `AUTOLOOP_MACHINE` set to the slot's machine, and starts the session on the `{"model", "effort"}` its ONE JSON line prints (the backlog skill's `officium-next-run.mjs` on Officium). A slot that holds a claim gets the run of ITS card (`AUTOLOOP_CARD`); any other slot gets the run of the first card no live claim on the machine holds (`AUTOLOOP_EXCLUDE`, the live claim keys, comma-separated), in the run's `--phases` when it has them (`AUTOLOOP_PHASES`, comma-separated). The tracker may use `AUTOLOOP_MACHINE` too: the slot has no session while it is asked, so whatever its machine still shows as actively worked is stale and can be ended, and the slot's own unfinished unit can come before the pick (Officium does both). The line may name that card as `"key"`: the prompt receives it as `{{CARD}}`, and the session claims it first instead of ranking the backlog again (`none` for a holder, which resumes its claim, or when no key came). A session that started on another model than its card's spends a whole turn only to relaunch; with it, a relaunch is the exception. A slot a relaunch restarted keeps the run it had; a failing or garbled run keeps the slot's run. The run may name its `toolTier` too; an unknown one makes the run no run at all. The `"key"` may be a card (`PROJ-12`) or an epic's in-flight review unit (`PROJ-12@review`). The run may name its `"role"`, the eligible role it was resolved for: `slot` prints it under "This session" and the session works as that role. `releaseCommand` (optional): when the launch of a session the supervisor picked a unit for fails (an error or a throw), it runs `<releaseCommand> <KEY>` with `AUTOLOOP_MACHINE` and `AUTOLOOP_CARD`, so the tracker's lease on the unit is put down at once instead of lapsing with no session on it (on Officium: `node .harness/skills/backlog/scripts/officium-claim.mjs release`). |
| `promptBlocks` | `false` | Starts each session in cache order: the rendered protocol, the run's role (its definition from `rolesDir`, default `.harness/market/roles`) and the unit's epic context pack go to an appended system prompt (`--append-system-prompt-file`), and the checkpoint and this session's values to the user message; the Claude Code child launcher also passes `--exclude-dynamic-system-prompt-sections`. Each flag only when the installed CLI's `--help` lists it. Measured on Claude Code 2.1.330 (first call of a run, cache read over all input): an identical second run reads 100% either way; when the user message differs, 60.8% with the blocks against 46.5% with the protocol in the user message, because `claude -p` places its own breakpoints (end of the system prompt, end of the last message) and a block boundary inside a message is not one. So the default stays the byte-identical prompt (`slot` prints the session's values), which reads 100% on a first call whose system prompt matches; turn this on when a role's definition and an epic pack are large and stable. |
| `unitContext` | none | `{command}`, for `promptBlocks`: run with `AUTOLOOP_CARD` (the picked unit) and `AUTOLOOP_MACHINE`, it prints ONE JSON line `{"epic", "pack", "checkpoint": {key, title, status, description, actionPlan}}` (on Officium: `node .harness/skills/backlog/scripts/officium-unit-context.mjs`). Without it the pack and checkpoint blocks are left out. |
| `microSweep` | none | `{checkpoints?, tokens?, roles?}` (3, 60000, `["core-implementer"]`). A sweep session of one of `roles` closes itself at a checkpoint boundary once it completed `checkpoints` checkpoints, or once its context grew `tokens` tokens with one built. The `officium-micro-sweep` hook writes the relaunch marker for the same run (`reason: "micro-sweep"`) and stops the turn. The supervisor relaunches on the same claim, a planned end that keeps the claim and counts no failure. Before every spawn the supervisor also reads the unit's checkpoint version, prior review returns and sibling keys. It records the checkpoint's base (the control branch tip at first launch, `bases.json` in the state dir) and reports staleness: commits since that base that touch a path the plan names in backticks and name no sibling checkpoint. The reads go to the session block and `AUTOLOOP_STALE`. |
| `routingOverrides` | none | `{command, measure?}`: a run the tracker routed (`"routing"` in the `pickRun` line: the lockfile's version, matrix hash, cell, target model and fallbacks) to a provider this machine cannot run is overridden for this machine, never copied into a per-user lockfile. The supervisor discovers the machine's inventory (launchable providers, providers whose key is set, by name only; local Ollama, LM Studio and vLLM models, their speed timed on one short Ollama generation with `measure`), runs `command` with `AUTOLOOP_INVENTORY`, and caches the overrides it prints in `routing-overrides.json` under the state dir, keyed by the lockfile's matrix hash and the inventory's hash. The run starts on the override with `override: true` (and `degradedQuality` when the nearest model is below the cell's floor); a cell nothing here can serve starts nothing and is logged. On Officium: `node .harness/skills/backlog/scripts/officium-routing-overrides.mjs`. |
| `workerFiles` | `[]` | Paths relative to the harness. Before picking work, the supervisor checks each file against the controller. A missing, linked or differing file disables that slot. Reconcile local changes through your normal harness process, then restart. The check never copies files or grants hook consent. |
| `usageRecovery` | none | On a missed Stop or a normal Codex exit, the supervisor runs `<command> --transcript <path> --session <id>` in the project root. It forwards the slot, machine and Codex launch context. Officium uses `node .harness/skills/backlog/scripts/officium-usage.mjs` and keeps the highest cumulative sequence for a thread. A retry of the same report is safe. Check the supervisor log for missing rollouts or delivery errors. |
| `tiers` | `{enabled: false}` | `{enabled, scratch, outputs, checks}`. With `enabled` true, a `read` or `comment` session is launched without the file-writing tools (see "Tool tiers"). `scratch` and `outputs` are the directories a held session may write to, relative to the project root; `checks` are the command prefixes a `comment` session may run (its declared checks). A `read` session runs no check and no CLI command. Disabled, every launch is as before. |
| `finalReply` | none | `{command}`: the final-reply poster, for a provider whose launcher carries `postsFinalReply: true` (its role leaves the final reply in a file, not in a tool call). Before such a launch the supervisor runs `<command> --count <KEY>` (prints `{"comments": n}`) and keeps the count on the slot; once the launcher reports the run ended (`result(id)` returns `{replyFile, streamFile, exitCode, killed}`), and before the stop, it runs `<command> <KEY> <reply> <stream> <exit> <killed 0|1> <count>`, which posts the reply as the card's one comment and makes the card's move, prints `{"outcome": word, ...}`, and the supervisor logs `slot <n>: final reply <outcome>`. A flagged provider with no command is refused (`provider <id> posts its final reply and finalReply.command is not set`) and never launched; a failed count skips that launch this poll. Claude Code carries no flag and is unchanged. Rollback: drop `finalReply.command`. |
| `baseline` | none | `{command}`: the control branch baseline. When the target has none recorded, the supervisor runs the command itself (no session) at most twice per target, from the project root with `AUTOLOOP_TARGET`, and never stops the loop for it. It prints ONE JSON line, the `systema` skill `open --json`. A new target, whether from `start` or `target --sprint`, is picked up on the next poll. |
| `remoteSwitch` | none | `{command, sweepCommand, sweepTimeoutMinutes = 50, sweepWorktree, pollSeconds = 20}`: the tracker's Start/Stop switch (see The supervisor). The command prints ONE JSON line, `{"command": "start" | "stop" | null}` (plus an optional `reason` string, `gate` object and `sweep` request), and runs from the project root with `AUTOLOOP_STATE`, `AUTOLOOP_MACHINE`, `AUTOLOOP_SLOTS` and `AUTOLOOP_TARGET`. Any number of slots. |
| `protectedPaths` | none | `{command}`: the protected paths gate. After `integrate <KEY> merge` merges cleanly the command runs from the project root with `AUTOLOOP_CARD`, `AUTOLOOP_CHANGED_PATHS_FILE` (one path per line), `AUTOLOOP_CHANGED_PATHS_TRUNCATED` and `AUTOLOOP_CHANGED_HEAD`; it prints ONE JSON line `{"held", "request"}` (the project's own script: on Officium it reports the paths to `cards.reportChangedPaths`, an MCP operation; the backlog skill's `officium-protected-paths.mjs` is that script: `{"command": "node .harness/skills/backlog/scripts/officium-protected-paths.mjs"}`). `held: true` aborts the integration and exits 5: the card waits on a person, who allows it or sends it back. A command that fails stops the integration with exit 1. |
| `doneCheck` | none | `{command}`: the done gate (worker protocol, step 7). Run from the project root with `AUTOLOOP_CARD` set to the held keys; it prints ONE JSON line, `{"open", "key", "reason"}` (the backlog skill's `officium-done-check.mjs` on Officium). `open: true` refuses the `done`; a failure lets it through with a warning. |
| `envCheckMinutes` | `10` | Positive minutes (fractions allowed) between two runs of the `preflight` command (asked with `--json`, which prints `{blocked: [{suite, reasons}], devApi}`). The supervisor caches the answer and passes the suites that are blocked, plus `dev-api` when the dev API is down, to the pick as `AUTOLOOP_ENV_DOWN` (comma-separated), so a review that needs a down environment is not handed out. A preflight that fails or times out passes nothing. |
| `preflight` | none | `{command}`: what this machine cannot run, asked once by `start` before any session; a non-zero exit is printed as a warning and the loop starts anyway (an epic's gate once spent 12.5 minutes learning that the dev API was down). |
| `watcher` | derived | Overrides only: the watcher's config is derived from the project (see "The machine watcher"). `enabled: false` keeps `start` from installing it; `repo` (the distro path holding `ops/local-dev/after-wsl-restart.sh`, default the tree's), `distro`, `officiumUrl` (the API base, default the backlog config's `apiUrl`, else `https://javadaba.com/api`), `projectId`, `machine`, `pollSeconds` 60, `snapshotMinutes` 10, `loopStaleMinutes` 10, `wslFailuresToAct` 3, `wslHungMinutes` 10, `wslHungMinutesUnderLoad` 20, `devApiUrl` (default the snapshot script's `healthUrl`), `docker` (`wsl` default: probed with `wsl.exe -e docker info` and started inside the distro; `windows`: the Windows CLI, then `dockerDesktop`), `loopCli` (default `.harness/skills/autoloop/scripts/autoloop.mjs`), `dockerDesktop`, `timeouts`. |
| `cli` | `node .harness/skills/autoloop/scripts/autoloop.mjs` | How the prompt tells workers to run this tool. |

## The machine watcher

`scripts/watch.mjs` is an algorithmic daemon (no model, no tokens) for the fault the supervisor cannot
see from inside: a hung WSL, or a supervisor that died. It runs natively on Windows **as the user**, from a
copy under `%LOCALAPPDATA%\autoloop-watcher\<slug>\` (never from the `\wsl.localhost` tree, which hangs
together with WSL), and each cycle probes WSL, Docker, the dev API and the loop's last beat. A fault climbs a
ladder, one rung at a time: stop the loop, `wsl --shutdown`, reset WSLService (only where it was allowed, below),
then restore what was running (`ops/local-dev/after-wsl-restart.sh`: the containers a restore can bring back, never a
Testcontainers or auto-remove one; each starts on its own, a missing published port is recreated through its compose
project, and the stack and the dev API are waited on; plus arm64 binfmt) and start the loop again, even when the script
failed. A restore that returned ok is not undone: while only the dev API is still down after it, the ladder waits `devApiGraceMinutes` (5) without restoring again, and a second restore of one incident never stops the supervisor the first one started. A latched `gave-up` fault leaves the board when the machine is healthy again, and a `wsl-hung` one (the watcher stopped the loop itself) also starts the loop again; a watcher that starts healthy
clears any fault a previous one left. A `wsl-hung` incident opens only when the WSL probe has failed at least `wslFailuresToAct` (3)
times in a row with no answer for `wslHungMinutes` (10), or `wslHungMinutesUnderLoad` (20) while the loop was last seen
paused for a heavy run: a loaded WSL fails isolated probes all the time (69 of 1,093 on 2026-11-15, runs of up to about
4 minutes), and any answer resets the window. `stop-loop` stays the first rung, but only runs once a hang is confirmed. Its result is the truth: `stop` exiting 0 only means `control.json` was written, so the rung polls `status --json` (up to `2 x pollSeconds + 30` s) for `stopping` or not running, else force-kills the checked supervisor pid with `taskkill /PID <pid> /F` and proves the pid is gone; only a proven stop is `ok`. A failed stop neither retries nor latches: the ladder goes on to `wsl --shutdown` (or `restore` when WSL answers), and the log line carries the outcome in `stop`.
Each cycle's log line carries the WSL probe's `ms`. A failed shutdown goes straight to the reset (a retry waits on the same hung service). A
rung that fails twice latches `gave-up`, with a 30 minute cooldown, and the toast says the owner is needed.

- **It comes with the loop, no administrator.** Setup pulls this skill; on Windows with the project in WSL,
  `start` runs `watch.mjs ensure`, which installs the watcher for the user (one scheduled task of the user's own,
  `autoloop-watcher-<slug>`, least privilege, at logon, started at once) or refreshes a stale copy, and prints one
  line. Its config is derived: tree, distro and repo from the UNC path; project, machine and Officium API from
  the backlog and autoloop configs; the dev API health URL from the snapshot script. `watcher` in the config only
  overrides; `watcher.enabled: false` turns it off.
- **It never installs an older watcher over a newer one.** The watcher carries its own version
  (`scripts/lib/watcher/version.mjs`, bumped with its code; a test fails when the code moves without it) and
  the install records it as `installed.version`. When the installed version is above this copy's, `start`
  prints `watcher: kept <installed> (this copy carries <ours>)` and changes nothing, so a harness pinned to an
  older skill cannot take back a fix. Equal, lower or no version falls back to the hash check.
- **It guards every autoloop on the machine, not only its own project's.** A `wsl --shutdown` ends every
  supervisor that runs from the `\\wsl.localhost` share, so at each snapshot the watcher finds the live
  supervisors in the process list (`autoloop.mjs supervise`, any version of this skill) and remembers each one's
  `start` arguments. The stop rung stops them all, the restore starts again each one that was running, and the
  stalled-loop probe watches each: a stalled loop is restarted alone, and another project's stall never reaches
  this project's board. A loop stopped on purpose is never started again. Only a tree under `/home` of the same
  distro is touched. **One watcher per machine:** `ensure` in a second project finds the first one's task and
  installs nothing, since two ladders would shut WSL down at once.
- **The WSL service reset is optional.** Killing a hung `wslservice` and restarting WSLService needs an
  administrator, so it is off until the person runs `watch.mjs elevate` once: Windows' own consent dialog (no
  administrator shell) registers one argument-free elevated task. Without it, a hung shutdown ends in `gave-up`,
  and the toast says how to allow the reset.
- **Commands.** `watch.mjs ensure|install|elevate|uninstall|status [--tree <dir>]`, `once` and `run --config <file>`.
- **Security.** The daemon is never elevated. The one elevated piece is the reset task: its script and task XML
  are fixed in `elevate.mjs`, travel inside the encoded command the consent dialog runs, and land in
  `%ProgramFiles%\autoloop-watcher\<slug>\`, whose ACL that step resets to administrators and SYSTEM (users read
  only); nothing elevated reads a user-writable file. The runner has a closed allowlist (argv arrays, no
  shell, hard timeout, process-tree kill) and never runs `ssh`, `scp`, `rsync`, `nc`, `tmux`, a Windows reboot or
  `wsl --unregister`. Tokens never go in argv, the log or the snapshot.
- **A WSL restart ends tmux.** Every tmux session, the production shell included, is gone: the toast says so,
  and the owner reopens them. The watcher never opens a production connection.
- **The board.** The watcher reports `POST /officium/v1/projects/<id>/autoloop/fault` with the heartbeat token
  (no beat needed: a hung machine cannot beat), and the board's Autoloop control shows a fault line until it
  recovers.
- **Runbook.** `doc://procedures/autoloop-watcher-install`: check it, allow the reset, roll it back.

## Limits

- **One machine.** Claims are directories in the git common dir. Several machines on one backlog
  need the tracker to claim (`next` excluding taken cards, a conflict for a second taker).
- **Unattended means bypassed permissions.** Workers start with `--dangerously-skip-permissions` by
  default, like any unattended agent; the project's own hooks are what guard it.

## A held card (spend cap)

When Officium's spend cap stops a session, the heartbeat hook leaves `.claude/autoloop.held` in the worktree. Once that session is idle the supervisor holds the slot: a `wip(<KEY>): held at the spend cap` commit, a push of `wt/<KEY>`, the claim released, the session stopped. It counts as neither a finished card nor a failed start. A raise on the card makes it resumable, and a later session resumes it.

The prompt's fallback `cards.next` passes `preferRun` with the session's own model and effort: among units of the same priority and phase, the one on that run is answered, so a tie costs no relaunch and a higher priority is never jumped.
