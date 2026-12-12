---
name: systema
description: Records a quality baseline when a control branch is opened, in the tracker's read-only Systema observatory. Use it when a control branch is created by hand (`systema open`), when asked for the baseline or the quality snapshot of a branch or commit, or when a score, a snapshot or "not measured" in Systema needs explaining. The autoloop calls it itself when it starts on a new target.
---

# Systema: a baseline per control branch

A control branch is judged against where it started. `systema open` finds the commit the branch forked
from its base ref (`merge-base`), records the branch, and snapshots that commit: the **baseline**.
Two branches forked from the same `main` share it, because a snapshot is keyed by its tree.

```
node <skill>/scripts/systema.mjs open [--branch <b>] [--base <ref>] [--json]
node <skill>/scripts/systema.mjs snapshot <ref> [--json]
```

Node 18, standard library. `--branch` defaults to the current branch, `--base` to `baseRef` in
`.harness/config/systema.json` (`origin/main`).

## What a snapshot holds

- The **test facts** of the commit: `.ci/local-tests.json` when its `commit` is exactly the snapshot's
  commit, else `{ "status": "not-measured", "reason": ... }`. Stored as the `test-facts` artifact.
- The `tests` domain's sub-metrics (`pass-rate`, `suites-green`) only when measured. **Never a total**: the
  server computes every score from sub-metrics, rejects a client total, and a domain nothing measured has
  no number. Systema shows "not measured", not 0.
- The **graph** of the commit (JAVA-1603): every workspace package, `javadaba-api` context and compose service, with
  its dependency edges, fan-in and fan-out and the tree hash of its path, in the `system-design` model shape plus a
  `meta` map. Stored as the `graph` artifact; Systema > System design draws it on xyflow and compares a sweep's
  graph with the baseline's for the change lens. `composeFiles` in the config lists the compose files to read.
- The **coverage report** (JAVA-1604): line and branch coverage per module (JaCoCo for the API, v8 for vitest
  packages, `node --test` lcov for the script folders), merged by `lib/coverage.mjs`, plus ratchet debt and dead
  exports with stable finding ids. Stored as the `coverage-report` artifact; Systema > Coverage shows it and the
  advisory gate (coverage on changed modules not below the baseline by more than `gate.coverageDropPoints`, no new
  ratchet debt, no red suite). Coverage is **observed, never a target** (ADR 0045): the gate reads drops, mutation
  score (JAVA-1611) is the detection measure. It only measures the working tree, so a commit that is not HEAD has
  no coverage (its modules say `not-at-head`), and a module that was not run is "not measured", never 0. `open` from a loop start passes
  `--no-coverage` so it never blocks; the first `sweep` measures, within `coverage.budgetMinutes`.
  `sweep --tip <sha>` measures that commit directly. The supervisor sets `SYSTEMA_SWEEP_DEADLINE_MS` to an absolute
  deadline in epoch milliseconds and `AUTOLOOP_SWEEP_REQUEST` to the request UUID. Systema reserves one quarter of
  the time left at startup, up to five minutes, for cleanup and API calls. Coverage, quality and mutation check the
  remaining measurement time when they launch. Systema validates the comparison before posting the verdict with the
  request UUID. The POST response supplies the branch's opening base. Standalone sweeps can still use
  `SYSTEMA_DEADLINE_MS` as a measurement cutoff.
- **Unit, e2e and combined figures** (JAVA-2730): `lines` and `branches` stay the unit figures. A module may also
  carry `e2e` and `combined`, each `{ lines: { covered, total } }`, and `combinedSource` (`both`, `unit` or `e2e`).
  **Combined is the union of the unit and e2e line sets per file, never a sum**: a line both sides reach counts once
  (`lib/coverage.mjs` `unionLines`; unit line sets travel in a sidecar keyed by content key, so a reused unit row still
  combines; every producer keys a file by its repo-relative path, or one source would count twice). A side that was
  not measured leaves its field absent, never 0: the view shows a dash, and `e2eReason` / `combinedReason` say why.
  The e2e run is bounded by `coverage.e2eBudgetMinutes`. `combinedSource` says which sides the figure holds: `both`
  is a union; `unit` (no e2e row) is the unit figure again, and `e2e` (no unit figure) is the e2e figure alone. A
  reused row keeps its unit fields only, so a baseline's e2e or combined figure is never carried into a sweep.
  **The gate compares like with like** (`SystemaGates.report` is the one place that enforces it): combined with
  combined only when the baseline's and the sweep's `combinedSource` are both `both`; every other pairing, a
  one-sided figure on either side or an old report without the fields, compares unit with unit. It never sets a
  union against a unit figure. A report without the new fields renders and gates as before.
- The **mutation score** (JAVA-1611): per module, Pitest for the API contexts and Stryker for the TypeScript
  packages, run by `lib/mutation-run.mjs` and folded into each module's `mutation` block (score, killed, survived,
  no coverage, timed out, survivors with `file:line`, mutator and a `new` flag against the baseline). Only changed
  modules are mutated, within `mutation.budgetMinutes` (default 30); a module whose content key matches the
  baseline's reuses its result (open-source PIT has no history file, so Java is reused by content key), and one
  that was not run says why: "not measured", never 0. The gate's `mutation-score` condition fails a changed module
  below `gate.mutationScore` (default 70) and names its new survivors. Mutation is never on a card's path
  (`scripts/test/mutation-off-the-gate.test.mjs`).
- The **architecture domain** (JAVA-1605, rubric v3, formula 4): `lib/architecture.mjs` turns `topology.py verify --json`
  (pattern-layer: 100 minus 20 per violation) and `scripts/architecture.mjs --json` (complexity: files over a ratchet bar plus
  functions over the cognitive-complexity threshold; code-health: ratchet debt, dead exports and duplicated blocks)
  into sub-metrics, and reports cycles as a counted modifier. Modularity is **judged**: it is null until
  `.harness/config/systema-judge-architecture.json` holds a judge output. Officium prices the modifiers (a client sends
  only ids and counts) and refuses an id it does not know. `--no-architecture` skips the domain.
- **Duplication, cognitive complexity and technical debt** (JAVA-1612): per module, folded into the coverage report.
  jscpd finds duplicated blocks (one finding per location, both naming the other path) and the module's duplicated
  share of its lines; sonarjs (`node scripts/architecture.mjs --complexity <n> --out <file>`) and PMD (the pom's
  `complexity` profile, `CognitiveComplexity` alone, no compile) find functions over `complexity.threshold` (default 15). Every
  finding carries `debtMinutes` (SonarQube model, `debt` in the config: ratchet 30, duplicated block 10 split between its two
  places, complex function 5 plus 1 per point over) and a module's debt is always the sum of its findings. An instrument that
  failed is "not measured" with its reason, never 0; findings are capped at 1500 per kind with the rest counted. The gate gains
  `no-new-duplicated-block` and `no-new-complex-function` (`gate.noNewDuplicatedBlock`, `gate.noNewComplexFunction`),
  and `sweep` prints each new one. Snapshot-only: never in an attestation suite, a package script or a turbo task
  (`scripts/test/coverage-off-the-gate.test.mjs`); `--no-quality` skips it.
- The **modularity judge** (JAVA-1605): `node <skill>/scripts/judge.mjs` collects the evidence (`collect.mjs`), builds the
  prompt from `references/rubric-architecture.md` (`pack.mjs`), asks one isolated `claude -p` and stores the answer in
  `.harness/config/systema-judge-architecture.json`. The output follows `references/judge-output.schema.json` (a byte-equal
  copy of the proving ground contract); anchors are in `references/calibration/architecture-v1.json`. An invalid or
  `unknown` answer stores a null score: "not measured", never 0. The market step `systema-judge` and the mod
  `systema-architecture` carry the same procedure.

When autoloop supplies a sweep deadline, Systema reserves up to five minutes for cleanup and API calls.
An instrument uses the smaller of its configured allowance and the time remaining at launch. Systema
stops instruments that reach their cutoff and marks unmeasured results with the reason `budget`.
Systema treats an inspection diagnostic on standard error as a listing failure, even on exit zero.
While inspection fails, Systema keeps signaling the instrument group and retries the listing.
Snapshot submission and completion wait for a listing that confirms the group has stopped. If
the fault persists through the sweep deadline, the supervisor reports the timeout and retains
the run-queue token and checkout until its own inspection confirms cleanup.
Mutation receives only the time left after coverage and quality. Standalone sweeps use the configured
coverage and mutation budgets.

## Credential

The machine's heartbeat token (`$OFFICIUM_HEARTBEAT_TOKEN`, else `~/.config/officium/heartbeat-token`) and
the project in `.harness/config/backlog.json`. With either missing, or Officium unreachable, the command
prints one line and exits 0: a baseline never fails a loop. Run it again later; an already completed
snapshot of the tree is reused, a running one is finished.

The flow `systema-baseline` is the same procedure for a session without the script.
