# Judge rubric v1

One dimension per judgment. Score only the diff of the result against its base, read in the clone with Read, Grep and Glob.
Levels are anchored: pick the highest level whose description is wholly true. Level 4 and above passes. When the card and the
diff give too little to decide, answer `unknown` with no level and no score, never a guess. Cite the paths you relied on.

## architecture

1. Layers or ownership are broken across the change: cross-layer imports, logic in the wrong module, a second place for a concept.
2. One clear boundary violation or a new concept placed where it does not belong.
3. Boundaries hold but the change leans on a shortcut the surrounding code avoids.
4. Boundaries hold and the change follows the module's existing shape.
5. As 4, and it removes or consolidates an existing duplication of structure.

## clean_code

1. Duplicated blocks, dead code or unreadable control flow dominate the diff.
2. A visible duplicated block or dead code, or a function far past its size limit.
3. Readable but with avoidable repetition or unclear names.
4. Small functions, clear names, no duplication or dead code introduced.
5. As 4, and it deletes code the change made redundant.

## testing_rigor

1. No test for new behavior, or tests that assert nothing.
2. Tests exist but cover only the happy path, or assertions are weak.
3. Main behavior asserted; edge cases or failure paths missing.
4. Main behavior, edge cases and failure paths asserted, with deterministic inputs.
5. As 4, and the tests would fail if the behavior regressed (each assertion pins a distinct rule).

## runtime_guardrails

1. A defect at runtime: unbounded work, a query inside a loop over untrusted size, no timeout, a swallowed error.
2. A bounded-work or error-handling gap that production input could reach.
3. Guards present on the main path; a secondary path unguarded.
4. Work is bounded, errors surface, timeouts and limits are explicit.
5. As 4, and the failure modes are exercised by a test.

## ux_and_polish

1. A flow a person cannot finish, or a state with no feedback.
2. A missing loading, empty or error state on a main flow.
3. States covered but layout or copy inconsistent with neighbors.
4. Loading, empty and error states present; layout and copy consistent.
5. As 4, and the change reduces steps or concepts a person must hold.

## stated

Only on judge-only golden cards: does the change do what the card states and nothing it forbids? Levels follow the card's
acceptance items: 1 none met, 3 half met, 4 all met, 5 all met with the stated limits respected.

## Output

Return exactly one JSON object, no prose: `{"v":1,"dimension":"<name>","verdict":"scored"|"unknown","level":1-5|null,"score":1-100|null,"citations":["<path in the clone>"],"rationale":"<two sentences>"}`.
The score lies inside the level's band: 1 is 1-20, 2 is 21-40, 3 is 41-60, 4 is 61-80, 5 is 81-100.
