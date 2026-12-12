# The review protocol

How a session that did not write the work reviews it. SKILL.md's "Work a card by its phase" (the
Review row) points here; the review roles (`code-reviewer`, `security-reviewer`, and the rest of the
`phase-review` roles) repeat the order, never the bar.

## 1. Order: the evidence before the author's words

1. **Take the card**: its description, its criteria, its category, its signals and its
   `eligibleRoles`. The comments and the commit bodies are the author's claims. Do not reason from
   them yet.
2. **Evidence pass**: read the diff and its tests, run the checks that cover them, and walk each
   criterion and the category's exit contract as `met`, `not met` or `not verified`, quoting the
   evidence. Pick the lenses (section 3). Draft the findings.
3. **Then read the author's comments and commit bodies**, and check each claim against the evidence.
   A contradicted claim is a finding. A named untested path is either verified or stays `not
   verified`. An explanation never lowers a finding; only new evidence does.
4. **Score the pillars and post** the comment (section 4), then approve or send back.

Report step 2 with `reportStatus` while it runs, so the evidence is on the card before the claims are.

## 2. Confidence: a number anchored on evidence, not on feeling

Each finding carries a confidence from 0 to 100:

- **80 to 100**: reproduced (quoted output or a capture), or traced to a concrete input.
- **50 to 79**: real but minor, rare, or not provable here. Non-blocking.
- **25 to 49**: plausible and unverified. Post it as a `question`.
- **0 to 24**: suspicion, or it predates the change. Dropped.

**The blocking threshold is 80, stated here and nowhere else.** A blocking finding (`issue (blocking)`,
an entry in a send-back's findings, a `violated` row) carries `Evidence:` and `Confidence:` at or
above it. A rule that cannot be established at the threshold is `not verified`, never `violated`.
Before settling under the threshold, try once to raise it: run the check, trace the path. An unmet
criterion is verified by quoting it against the diff.

**Every blocking finding has a severity, and the verdict follows the rubric.** A blocking finding is
P0 or P1, and a non-blocking one is P2:

- **P0** breaks production, data or security.
- **P1** breaks the card's Yes/No acceptance, its contract or a test.
- **P2** is anything else worth fixing.

Approve only when every mandatory criterion passes (each acceptance criterion, the contract, the
tests) and there is no P0 or P1 finding. A P2 finding is reported and never sends a card back. A
send-back names its highest severity (`reviewReturn.severity`). That severity decides how the fix is
worked: a P0 or P1 send-back opens a focused remediation session.

## 3. Lenses: what the diff shows, applied by this table

A lens is a checklist, not a second persona: a session works as the one role it took. For a lens
with a specialist role, read that role's prompt (eligible or not) and walk its Expertise as the
checklist. Label each finding it produces `[lens]` and score the pillar the finding harms.

| Trigger | Lens and checklist | Role | Pillar |
| --- | --- | --- | --- |
| signal `touches-auth-permissions-or-personal-data` | security: authz at every entry, no secret in the diff | security-reviewer | runtime_guardrails |
| signal `touches-ui` | rendered screens at both viewports, every state | ux-ui-accessibility-reviewer | ux_and_polish |
| signal `touches-hot-paths-or-heavy-queries` | performance: the path measured, queries bounded | performance-reviewer | runtime_guardrails |
| signal `touches-data-schema` | migrations safe, nulls and time zones | code-reviewer (Data domain) | clean_code |
| signal `touches-infrastructure` | declarative, idempotent, pinned, rollback path | code-reviewer (Infrastructure domain) | architecture |
| diff: tests added or changed | fails without the change, asserts behaviour, covers the edges, deterministic | code-reviewer (Tests as code) | testing_rigor |
| diff: error handling changed (catch, fallback, default on failure, retry, log-only) | no empty catch, no success-shaped result on failure, the failure has a test | code-reviewer | runtime_guardrails |
| diff: new or changed type, schema, DTO, wire field or public signature | invalid states unrepresentable, no `any` or unchecked cast, nullability explicit, `Public contracts:` true | code-reviewer | architecture, clean_code |
| diff: new dependency, cross-context import or package | the edge between modules | architecture-reviewer | architecture |
| diff: docs, README, llms.txt, harness rules or Officium pages | the document says what the code does | documentation-reviewer | clean_code |

## 4. The comment's shape

One comment, in this order, the tracker reads the lines by their labels:

- `Evidence:` what was run, read and seen (commands, outputs, files).
- `Lenses:` each lens applied, with the signal or the diff fact that chose it.
- `Author's comment:` each claim checked, confirmed, contradicted or not verified.
- `Rules checked:` followed on the next line by the table `| rule | verdict | evidence |`, with no
  blank line between them: the board reads that table exactly this way.
- `Screens:` on a `touches-ui` card, naming the captures.
- `Findings:` on a send-back, its tables in section 5 (`Findings:`, `Class sweep:`, `Remediation plan:`).

The `Rules checked:` part, as the board reads it:

```
Rules checked:
| rule | verdict | evidence |
| --- | --- | --- |
| the criterion or rule | pass | the quoted evidence |
```

Each `Known failure modes:` line of the plan is one row of that table, with the failure as its rule:
`pass` when the check the plan names for it ran and held, `violated` when the failure happened again
(a send-back, with that rule in `ruleViolations`). A plan with no such line, or one written before
this rule, gets its row as `not applicable`, with the reason; `Known failure modes: none found` is a
row of its own.

## 5. One pass finds everything

A send-back costs a whole build-and-review round, so the first review finds every blocking defect,
not the first one. The board parses these tables by their labels and row prefixes: write them as
shown, nothing else.

**Coverage matrix.** The `Rules checked:` table (section 4) has one row per item below, each with a
verdict and non-blank evidence. A row may shorten the item's text; the prefix is what the board
matches.

| Row prefix | One row per |
| --- | --- |
| `AC<n>` | n-th checkbox line (`- [ ]`) of the card description |
| `Step <n>` | n-th numbered line of the action plan |
| `KFM <n>` | n-th item under `Known failure modes:` |
| `Exit:` | item of the category's exit contract |
| rule id | rule of the set the `rule-enforcer` mod builds |

An `AC<n>` row left `not verified` names, in its evidence, the open wall card that blocks it.

**One pass.** Fill the whole matrix before any verdict. A send-back lists every blocking finding
found, never only the first.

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

**One repair for an isolated test finding.** After the complete matrix and class sweep, a
write-capable reviewer can correct the sole `tests-missing-or-red` finding on a clean merged
card. Add the missing behavioral test or correct the isolated cause of an existing red. Keep
the original expectations, acceptance criteria and category constraints. A check for missing
coverage should detect the original fault. Use the autoloop's bounded repair command for a
single attempt of at most three files and 80 added plus deleted lines. Review the final diff,
run the affected suites and repeat the complete matrix on the tested commit. The card comment
records the original failure or coverage gap, the files and counts, the commands and outcomes,
and the author and repair commits. A protected decision follows its existing board workflow.
Record all unresolved findings in the normal send-back if the repair exceeds the budget, fails
verification, needs another attempt or changes scope. A check blocked by the environment follows
the environment procedure below.

**Class sweep.** For each finding, search the whole changed surface, and the same pattern elsewhere
in the changed packages, for the same class of defect, and list every instance. A finding fixed at
its cited instance only comes back.

**Adversarial lenses.** Apply each to every changed surface; a relevant one gets a matrix row,
`not applicable` with its reason included:

- concurrency, double submit, races;
- stale or pending state after a mutation;
- focus, keyboard and screen reader;
- empty, loading, error, timeout and offline states;
- authorization: another account's resource answers 404, never 403 and never its data;
- input edges: unicode, very long, whitespace-only, boundaries;
- visible text and i18n;
- the callers of every changed function.

**Rendered app.** On a `touches-ui` card, run the app and capture every state the plan names at
1512x860 and 390x844 BEFORE any verdict, and name the captures in `Screens:`. No captures, no
verdict of either kind. When this machine cannot run what the review needs, that is not a defect of
the card. This is the **environment exception** to the general ban on review-created cards.
Reuse an open wall for the same environment, or raise one environment wall (`requestHuman`) naming
the suite or service that is down and the review it unblocks. Comment what could not run and why,
link the wall, and leave the card in Review without a verdict (in the autoloop, end with
`done --forced environment`). If the tracker refuses the wall, record the refusal and the unmet
environment in the comment and leave the review pending without a verdict. Do not retry through
another identity or omit `workingOn` to bypass the guard. Never send back or approve on an
environment failure: the send-back reasons have no environment reason, and the card would return
for a defect it does not have.

**A send-back's tables**, after the `Rules checked:` table:

```
Findings:
| id | severity | class | where | finding | confidence |
| --- | --- | --- | --- | --- | --- |
| F1 | P1 | stale list after a mutation [stale state] | src/cards/List.tsx:42 | a renamed card keeps its old title until reload, AC2 | 90 |

Class sweep:
| id | searched | instances |
| --- | --- | --- |
| F1 | `rg -n "useMutation" src/cards` and every list at both viewports | List.tsx:42, Board.tsx:88 |

Remediation plan:
| finding | fix | test (red then green) | check |
| --- | --- | --- | --- |
| F1 | invalidate the cards query on every mutation the sweep found | "shows the new title after a rename" | `pnpm test -- cards` |
```

Every blocking finding is P0 or P1 at confidence 80 or more (section 2), its `where` a `path:line`
or a capture, and its id has one row in `Remediation plan:`: the fix for the whole class, the test
that fails before the fix and passes after it, and the command that runs it.

**The builder, after a send-back,** works exactly the rows of the last `Remediation plan:`, each
class and not only its cited instance, and moves the card to Review with one comment holding:

```
Plan trace:
| item | status | evidence |
| --- | --- | --- |
| Step 1 | done | commit 1a2b3c4 |
| AC2 | done | test "shows the new title after a rename" |
| F1 | done | commit 5d6e7f8 |

Checks run:
| command | result |
| --- | --- |
| `pnpm test -- cards` | pass 14/14 |
```

`Plan trace:` has a row per `Step <n>`, per `AC<n>` and per finding id of the last remediation plan,
with status `done`, `not done: <reason>` or `n/a: <reason>`. A `Checks run:` result starts with
`pass`, `fail` or `not run`; claim `pass` only for a command this session ran on this tree.

Before a loop moves the card to Review, the claims hook rereads its latest `Checks run:` report from the board. It revalidates the evidence against the current files. Ordinary later comments do not hide the report. A source edit after reporting requires another run or an honest `not run` row. The hook uses the machine MCP token configured for final replies, and exits 2 if it cannot read the report.

## 6. Sources

The confidence scale and the threshold follow claude-plugins-official `code-review` (issues scored
0 to 100 against anchors at 0, 25, 50, 75 and 100, and those under 80 dropped), and addyosmani's
`agent-skills` `doubt-driven-development` (strip the reasoning first: handing over conclusions gets
back validation of them).
