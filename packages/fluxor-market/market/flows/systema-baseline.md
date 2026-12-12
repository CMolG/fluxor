# systema-baseline: a control branch's baseline, by hand

The same procedure as `systema open` in the `systema` skill, for a session that has the tracker's
Systema operations but not the script.

1. **Find the baseline.** `git merge-base <branch> <base ref>` is the commit the branch forked from; its
   tree is `git rev-parse <commit>^{tree}`.
2. **Record.** `systema.branches.open` with the branch name, that commit and that tree, then
   `systema.snapshots.start` for the commit. A snapshot of the same tree that is already completed is
   reused: stop there.
3. **Collect the test facts.** Use `.ci/local-tests.json` only when its `commit` is exactly the baseline
   commit. Anything else is `not-measured` with the reason; never borrow the nearest run's numbers.
4. **Submit and complete.** `systema.snapshots.submit` with the `tests` domain's `pass-rate` and
   `suites-green` sub-metrics (none when not measured) and a `test-facts` artifact, never a total;
   then `systema.snapshots.complete`.

5. **Judge modularity** (`judge-architecture`): run the anchored rubric and keep the output only when it validates against the judge schema; otherwise modularity stays not measured.
