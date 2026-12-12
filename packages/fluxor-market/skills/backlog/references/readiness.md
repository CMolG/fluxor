# Is the card ready?

Step 5 of the session. A card is ready when every decision below is **answered**: written on the
card (description, a person's comment, an answered wall), or derivable from the code, a recorded
decision or the project's rules, with that source named in the action plan. Where the project keeps ADRs (`decisions.docPrefix`), search them first: the SKILL's "Decisions (ADRs)". Anything else is
**open**, and an open business decision is never guessed.

## Always (P0: no safe plan without them)

| Decision | Answered when the card says |
| --- | --- |
| **Objective** | What outcome improves, for whom; what happens if nothing is done. |
| **Scope** | Which users, products, plans or surfaces it covers, and what it leaves out. |
| **Rules** | The conditions, limits, thresholds and deadlines that apply. |
| **Lifecycle** | What happens on success, failure, cancellation, expiry, or while pending. |
| **Acceptance** | The cases that prove it done: success, error, edge, and how anyone sees them. |
| **Compatibility** | When the card changes existing behavior: what happens to current users, clients and stored data. |

## When the card touches it (P1: no safe acceptance without them)

User-facing states and copy · messages (channel, timing, failure) · reporting and events ·
legal, consent, privacy or retention · rollout and rollback trigger · abuse and limits ·
what support must see or do.

## Who answers

- Apply the project's `decisionPolicy` first. Resolve technical choices and delegated product
  choices from the request, acceptance criteria, project rules and relevant recorded decisions.
  If a choice is reversible and within scope and authority, record the source and rollback in the
  plan and proceed.
- Use `requestHuman` only for an unresolved requirement that needs a person. Name the exact
  authority or access missing, the smallest action, the observable result and what it unblocks.
  Continue any independent work. Ask only the questions the person must answer.

## With the requirements pipeline

For those remaining questions, if `jira-agentic-requirements-pipeline` is installed, write
the card as its `TicketSnapshot`, run `discovery`, `generate-questions` and `request-human`, and
send the draft it writes as the wall. Its catalog has thirty categories and their P2 questions,
which are never blocking. Once answered, its `resolve-contract` gives the decisions to post on
the card as one comment, and the action plan cites that comment.

## Testable plan

Where the project asks for testable plans (a feature, enhancement, bug or userStory card is refused out of Refine without them), the action plan opens with `Base:` and `Role:`, then states, each as a line that opens with its label:

- numbered steps, each naming its check on its line (`check: <command or test>`) or on a following `Check:` line;
- `Contract:` the signatures it adds or changes, `Conditions:` its boolean conditions, `Error modes:` how it fails, `Test specs:` the tests that prove it, and `Acceptance:` followed by Yes/No questions, each ending in `?`;
- on a card that touches the UI, `States:` (initial, empty, loading, error, timeout, offline, as they apply) and `Viewports: 1512x860, 390x844`.

A small enhancement, planned:

```
Base: control branch
Role: tech-lead
1. Trim the title before saving - check: `node --test title.test.mjs` red, then green
2. Show the trimmed title in the list
Check: `pnpm --filter list test -- Title` passes
Contract: `saveTitle(raw: string) -> string`
Conditions: the saved title never starts or ends with whitespace
Error modes: an empty title after trimming is `invalid_title`
Test specs: title.test.mjs, "trims", "rejects blank"
Acceptance:
- Does a title typed with trailing spaces appear trimmed in the list?
```
