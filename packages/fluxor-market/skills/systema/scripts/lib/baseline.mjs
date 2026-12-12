// `open` and `snapshot`, with git and the Officium call injected so the tests need neither.
import { domainsOf, testFacts } from './test-facts.mjs';

/** The `graph` artifact when a collector is wired; its failure skips the artifact, never the snapshot. */
async function graphArtifact(graph, sha) {
  try {
    return graph ? [{ kind: 'graph', content: JSON.stringify(await graph(sha)) }] : [];
  } catch {
    return [];
  }
}

/** The coverage-report artifact when a collector is wired (JAVA-1604); a failure skips it, never the snapshot. */
async function coverageArtifact(coverage, sha, base) {
  if (!coverage) return { artifacts: [], reason: 'coverage disabled' };
  try {
    const report = await coverage(sha, { base });
    if (!report?.modules.length) return { artifacts: [], reason: 'no coverage modules reported' };
    return { artifacts: [{ kind: 'coverage-report', content: JSON.stringify(report) }] };
  } catch (error) {
    return { artifacts: [], reason: `coverage failed: ${error.message}` };
  }
}

/** The `architecture` domain when a collector is wired (JAVA-1605); a failure skips the domain, never the snapshot. */
async function architectureDomains(architecture, sha) {
  try {
    return architecture ? [await architecture(sha)] : [];
  } catch {
    return [];
  }
}

/** Snapshots `ref` (a commit): reuses the tree's one, otherwise measures it and completes it. */
export async function snapshot({ ref, base, git, call, readAttestation, machine, now = Date.now, graph, coverage, architecture }) {
  const started = now();
  const sha = git(['rev-parse', `${ref}^{commit}`]);
  const tree = git(['rev-parse', `${sha}^{tree}`]);
  const { snapshot: snap, reused } = await call('POST', '/snapshots', { ref: sha, tree, machine });
  if (reused && snap.status === 'COMPLETED') return { snapshot: snap, reused, facts: null, coverageNotMeasured: 'existing snapshot reused' };
  const facts = testFacts({ sha, readAttestation });
  const covered = await coverageArtifact(coverage, sha, base);
  const arch = await architectureDomains(architecture, sha);
  await call('POST', `/snapshots/${snap.id}:submit`, {
    domains: [...domainsOf(facts), ...arch],
    artifacts: [{ kind: 'test-facts', content: JSON.stringify(facts) }, ...await graphArtifact(graph, sha), ...covered.artifacts],
  });
  const done = await call('POST', `/snapshots/${snap.id}:complete`, { tokens: 0, minutes: Math.round((now() - started) / 60000) });
  const report = covered.artifacts.length ? JSON.parse(covered.artifacts[0].content) : null;
  const rows = report?.modules ?? [];
  const mutation = rows.filter((m) => m.mutation?.measured).map((m) => ({ path: m.path, ...m.mutation }));
  return { snapshot: done, reused, facts, coverageModules: rows.map((m) => m.path), mutation, findings: report?.findings ?? null,
    ...(covered.reason ? { coverageNotMeasured: covered.reason } : {}) };
}

/** Opens `branch`: records it with the commit it forked from `baseRef`, then snapshots that commit (the baseline). */
export async function open({ branch, baseRef, git, call, readAttestation, machine, now, graph, coverage, architecture }) {
  const base = git(['merge-base', branch, baseRef]);
  const baseTree = git(['rev-parse', `${base}^{tree}`]);
  const record = await call('POST', '/branches', { name: branch, baseRef: base, baseTree });
  const baseline = await snapshot({ ref: base, git, call, readAttestation, machine, now, graph, coverage, architecture });
  return { branch: record, ...baseline };
}
