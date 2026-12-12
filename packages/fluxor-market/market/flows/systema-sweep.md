# systema-sweep: a control branch's regression sweep, by hand

The same procedure as `systema sweep` in the `systema` skill, for a session that has the tracker's
Systema operations but not the script. Advisory: nothing it finds blocks a merge.

1. **Find the tip and the baseline.** The tip is `git rev-parse <branch>`; the baseline is
   `git merge-base <base ref> <tip>`, the current one, since the branch may have merged `main` since it
   opened. Both need their tree (`git rev-parse <commit>^{tree}`).
2. **Snapshot both.** `systema.snapshots.start` for each commit; a completed snapshot of the same tree is
   reused. Collect test facts only from an attestation made on exactly that commit, otherwise
   not-measured with the reason; one `tests:red:<suite>` finding per red suite, with the run as evidence.
   Submit without any total, then complete.
3. **Compare and record.** `systema.compare` with the baseline and the sweep snapshot, then
   `systema.branches.recordSweep` with the branch, the sweep, the baseline ref and its snapshot. Report one
   line per regressed domain with its new findings, and say when the merge-base is not the one the branch
   opened at.

**Judge modularity** (`judge-architecture`, before submitting): run the anchored rubric and keep the output only when it validates against the judge schema; otherwise modularity stays not measured.
