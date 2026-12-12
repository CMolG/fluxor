---
name: proving-ground
description: A local, isolated copy of Officium, the harness and the autoloop that works frozen golden cards and measures each result (benchmark, proving ground, trial, arm, ship or no ship). Use it when someone wants to benchmark a change to the loop, a harness rule, a hook, a model or an effort setting, compare a control against a challenger, run a trial or a smoke run, check a spend cap, or bring up the isolated stack. Never touches production.
---

# Proving ground

Contract: `doc://contracts/proving-ground`. Routing vocabulary for the next search: **benchmark,
proving ground, trial, arm, control, challenger, golden card, smoke run, ledger, gate**.

A trial runs one golden card in a clean clone, against a local Officium API on its own port and
database, and appends one `v: 1` ledger line. Nothing reaches `javadaba.com`, `origin` or the real
board.

## Commands

`node scripts/cli.mjs <command>` from this folder:

- `caps <runDir> <kind> [--usd N]`: refuses (exit 1) when the next trial would cross a cap.
- `up <runDir>` and `down <runDir>`: the isolated stack (`references/stack.md`). `down` reads only
  `<runDir>/stack.json`.
- `clone <slot> <poolRepo> <sha> <runDir> <KEY>`: the clean clone of one trial.
- `token <apiUrl>`: the PKCE bearer for the local API.
- `mkconfig <clone> <KEY> <projectId> <runDir> <apiUrl> <keyPrefix>`: the harness overrides.

`node scripts/smoke.mjs <runDir> <poolRepo> <baseSha> <goldenCard.json> <markdown>`: one trial end to
end (caps, stack, seed, clone, overrides, autoloop, grade, meter, ledger, down). It fails when any
session reached a non-loopback host. Not run yet: it needs the owner workspace-trust accept for the
clone path and spends up to the trial cap.

Judge (contract `doc://contracts/ai-judge`): vocabulary **judge, rubric, panel, calibration, kappa, planted regression**.

- `judge <runDir> <trialId> <dimension> <cloneDir> <cardText file>`: one isolated `claude -p` judgment of one
  dimension, appended to `<runDir>/judge.jsonl` (`references/judge-output.schema.json`). A malformed answer gets
  one retry; a failure is `verdict: error, score: null`, never 0. It refuses a panel with no file in
  `calibration/` for its hash. The rubric is `references/rubric-v1.md`.
- `calibrate run|stability <calset.json> --repo <dir> --store <dir> --out <dir>`: agreement (kappa, sensitivity,
  specificity, Unknown rate, Spearman against diff size) on known outcomes read from the board, then stability
  against planted regressions. A dimension is gradable only at kappa >= 0.6, s <= 10 and the plant flagged;
  otherwise report-only. Spend counts under `caps.calibrationUsd` (60), inside `weekUsd`.
- `scripts/calset.mjs` builds the set from board exports; a dimension short of 10 per class is `insufficient`.
- `outcome.mjs` runs `houseGates` (default `.githooks/pre-commit`) on a result; `grade.json` gains `houseGates`.
- `compare.mjs <ledger.jsonl>` adds `quality` from the sibling `judge.jsonl`.

`scripts/golden.mjs` (verify, seal, index), `golden-from-screen.mjs` and `golden-lib.mjs` serve the golden set (`references/formats.md`).

`scripts/stats.mjs`, `ledger.mjs`, `compare.mjs`, `meter.mjs` and `grade.mjs` are libraries and
CLIs for the numbers. The formats are in `references/formats.md`. `tests/vectors/decision-v1.json`
pins the Node statistics for the Java side (JAVA-2190).

## Rules that hold

- Never stop a process by name: `down` kills the pids it recorded, after checking each one's cwd.
- Never use port 8088, 18081+offset or 8081+offset. The probe skips them.
- The user-scoped MCP points at production: a trial's sessions run with `--strict-mcp-config`.
