# officium-integration-gate: Merge Before Review

Before an agent moves a card into review, or completes a checkpoint of an epic, this hook merges the card's commit with the freshly fetched control branch, without touching your working tree, and runs your checks on the merged result. A conflict, or a check that fails, stops the move and shows the agent the files and the output, so it fixes them in the same session and the card keeps its column.

Name the control branch in `.harness/config/integration-gate.json` (`controlBranch`; a loop names it on its own), and the checks to run on the merged tree:

```json
{
  "controlBranch": "feat/my-control-branch",
  "prepare": "pnpm install --frozen-lockfile --offline",
  "checks": ["pnpm -r typecheck", "node scripts/local-tests.mjs --affected --base {base}"],
  "timeoutSeconds": 540
}
```

Without `checks` it only proves the merge is clean. Without a control branch it does nothing.
