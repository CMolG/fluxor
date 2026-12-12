# systema-architecture: Architecture Score Modifier

When this modifier is active, the architecture domain of a Systema snapshot is built the way the `systema` skill does.

## Rules

1. **Measure what a tool can measure.** pattern-layer, complexity and code-health come from the topology and ratchet JSON, never from an estimate.
2. **Judge only modularity**, through the anchored rubric and a schema-valid output. No valid output means the sub-metric is not measured.
3. **Never send a total or a point value.** A client sends sub-metric values, and modifiers as an id and a count (`package-cycle`, `archunit-green`); Officium prices them and refuses any other id.
4. **Unmeasured is not zero.** A sub-metric nobody measured is reported as such.
5. **Every insight carries evidence** and, when it concerns a file, its path.
