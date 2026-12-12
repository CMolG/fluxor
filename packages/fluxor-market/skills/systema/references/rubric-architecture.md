# Rubric: architecture > modularity (v1)

The one sub-metric of the `architecture` domain that a tool cannot measure. A judge reads the evidence pack
(`scripts/pack.mjs`) and the files it cites, and answers ONE JSON object that validates against
`judge-output.schema.json` (`dimension: "modularity"`).

Modularity asks: **can a part be understood, changed and replaced without reading the others?**

| Level | Score | Anchor |
| --- | --- | --- |
| 5 | 90-100 | Every package has one reason to change and a narrow public surface. Dependencies point one way. A change to one package never forces edits in an unrelated one. |
| 4 | 70-89 | Boundaries are clear; one or two packages carry a second responsibility, or one seam leaks an internal type. |
| 3 | 50-69 | Boundaries exist but are crossed regularly: hubs with a high fan-in AND fan-out, shared "utils" growing, a feature split across three packages. |
| 2 | 25-49 | Most packages know about their neighbours' internals. A change fans out. |
| 1 | 1-24 | No boundaries a reader can name: one package does everything, or everything reaches into everything. |

## Rules for the judge

- Cite at least one relative path that exists in the tree. A `scored` verdict without a citation is invalid.
- Judge the structure the pack shows, never its line count: size is `complexity`, already measured.
- Topology violations and cycles are already priced (`pattern-layer`, the `package-cycle` modifier). Do not
  subtract for them again; use them only as evidence of where a boundary leaks.
- If the pack does not settle it, answer `"verdict": "unknown"` with `level` and `score` null. That is never a
  low score: Systema shows "not measured".
- `rationale` is at most 500 characters: it is stored as the sub-metric's evidence.
