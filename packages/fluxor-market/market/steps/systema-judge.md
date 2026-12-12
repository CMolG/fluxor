# systema-judge: Judge One Dimension Step

A single step that judges ONE dimension a tool cannot measure, in the way the `systema` skill's `judge.mjs` does.

## What this step does

- Reads the evidence pack and the files it cites (Read, Grep, Glob only).
- Scores the dimension against the anchored rubric (`references/rubric-architecture.md` in the `systema` skill).
- Answers one JSON object that validates against `judge-output.schema.json`.

## Contract

- **Input:** the dimension, its rubric and an evidence pack.
- **Output:** `{"v":1,"dimension","verdict":"scored|unknown","level","score","citations","rationale"}`.
- **Suggested tools:** `read_file`, `search_files`.

## Rules

- A `scored` verdict cites at least one path that exists.
- Evidence that does not settle the dimension is `unknown` with null level and score: it is never a low score.
- A finding a tool already priced (a topology violation, a cycle) is not subtracted again.
