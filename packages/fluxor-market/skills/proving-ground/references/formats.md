# Formats (v: 1)

The ledger line is `v: 1`, written by `scripts/ledger.mjs`. A JAVA-1046 line maps run to runId, key to
cardId, cliCostUsd to clientUsd and outcome to stopped; fw and benchKey go to `extra`, and unknown fields
go to `extra` too. A Frontier `PFLedgerRecord` maps field by field the same way (round-trip tested in
`tests/ledger-caps.test.mjs`). Statistics: R6 is total client spend divided by clean deliveries, failed
spend in the numerator. `tests/vectors/decision-v1.json` (seed 1841, 10,000 resamples) pins them.

## Judge (JAVA-1835)

`<runDir>/judge.jsonl`, one `v: 1` record per judgment (`references/judge-output.schema.json`): `runId, trialId
(<KEY>.<arm>.<n>), dimension, panel (hash), verdict (scored|unknown|error), level, score, calibrationVersion,
judgeUsd, judgeOutputTokens, diffLines, elapsedMs, malformedRetry, citations, error {kind, message}`. An error has
`score: null`. `calibration/<panel hash>.json`: `{v, version, panelHash, dimensions: {<d>: {agreement, stability,
gradable}}, spendUsd}`. `grade.json` adds `houseGates {pass, failed[]}`.

## Golden set (JAVA-1834)

`.harness/golden/v1/index.json` (published to Fluxor as a files item, never in git) plus one folder per card,
`<id>/`: `card.md` (the frozen text: title and description only, no comments, links or action plan),
`golden.json`, `grader.mjs` (`install`, `commands`) and `hidden/<path>` (the hidden test files).

- `golden.json` adds `revision`, `heldOut`, `lineage {authoredFrom, revision, retiredAt}` and
  `mix {category, ui, underSpecified, source}` to the contract's card fields. `grader` is `stated-only` or
  `judge-only` (no command can check it; `golden.mjs verify` skips it). A UI card also carries
  `screens {widths:[375,1280], states:[...]}`.
- `index.json`: `{v, activeRevision, heldOutSeal, cards:[{id, revision, heldOut, smoke, grader, kind, mix,
  sourceKey}]}`. A held-out card is listed by id and flags only (no `sourceKey`). Revision 1 holds 12 cards (3
  held-out, 6 smoke that are never held-out, at least 2 UI, at least 1 under-specified); revision 2 is staged
  with 12 (3 held-out, 2 UI, 1 under-specified). `golden.mjs index` checks these rules.
- Held-out cards live only in `~/proving-ground/heldout/v1.tar.gz.enc` (`openssl enc -aes-256-cbc -pbkdf2`, key in
  `~/.config/proving-ground/heldout.key`, mode 600). `mkconfig.mjs` writes `permissions.deny` for that store, the
  key and `.harness/golden/**` into each trial clone's `.claude/settings.local.json`; the clone holds no golden file.
- `golden.mjs verify <id>|--all`: red at `baseCommit` twice, green at the card's last result commit twice (each side
  starts from a clean `node_modules`). `golden.mjs seal [--check] [--archive f]`: sha256 of the canonical JSON of
  the held-out list (every file hash of each card, plus the archive's sha256), written to `heldOutSeal`. `--check`
  needs the held-out folders extracted next to the index.
- `golden-from-screen.mjs <KEY> <id> --bench ~/bench/1758 --out <dir>` builds a card from a JAVA-1758 screen record.
