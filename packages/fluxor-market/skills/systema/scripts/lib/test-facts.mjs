// The test facts of a commit, and the `tests` domain a snapshot submits from them. Pure: git and the
// file system are injected. A commit with no attestation of its own is "not measured", never a number.

/** `.ci/local-tests.json`'s run, when it was made on exactly `sha`; otherwise `{ status: "not-measured", reason }`. */
export function testFacts({ sha, readAttestation }) {
  let run;
  try {
    run = JSON.parse(readAttestation());
  } catch {
    return { status: 'not-measured', reason: 'no attestation file in this checkout' };
  }
  if (run?.commit !== sha) {
    return { status: 'not-measured', reason: `the attestation is for ${String(run?.commit ?? 'no commit').slice(0, 12)}, not ${sha.slice(0, 12)}` };
  }
  const suites = (run.suites ?? []).map((s) => ({ name: s.name, ok: s.ok === true, seconds: s.seconds ?? null }));
  if (suites.length === 0) return { status: 'not-measured', reason: 'the attestation lists no suites' };
  return { status: 'measured', commit: sha, date: run.date ?? null, runAt: run.runAt ?? run.date ?? null, suites };
}

/** The domains a snapshot submits: `tests` when measured, none otherwise (the view then says "not measured"). */
export function domainsOf(facts) {
  if (facts.status !== 'measured') return [];
  const green = facts.suites.filter((s) => s.ok).length;
  const rate = Math.round((100 * green) / facts.suites.length);
  const red = facts.suites.filter((s) => !s.ok).map((s) => s.name);
  return [{
    domain: 'tests',
    subMetrics: [{ id: 'pass-rate', value: rate }, { id: 'suites-green', value: green === facts.suites.length ? 100 : 0 }],
    modifiers: [],
    highlights: [`${green} of ${facts.suites.length} suites green`],
    insights: red.length ? [`Red: ${red.join(', ')}`] : [],
    findings: facts.suites.filter((x) => !x.ok).map((x) => ({
      id: `tests:red:${x.name}`,
      title: `Suite ${x.name} is red`,
      evidence: `commit ${facts.commit.slice(0, 12)}, attestation run ${facts.runAt ?? 'unknown'}, suite ${x.name} failed${x.seconds == null ? '' : ` after ${x.seconds}s`}`,
    })),
  }];
}
