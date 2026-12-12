// Whether the checkpoint a session is about to build went stale since it was first handed out. Only an EXTERNAL commit
// counts: one on the control branch, after the checkpoint's base, that touches a path its plan names and does not name
// a sibling checkpoint of the same epic (two siblings editing one file is the sweep working, not staleness). The base
// is the control branch's tip the first time this machine launched on the checkpoint, kept in `<stateDir>/bases.json`.
// Pure but for `readJson`, `writeJson` and `git`, all injected.

const PATH = /`([A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@[\]()-]+)+)\/?(?::\d+)?`/g;

/** The repository paths a plan names in backticks (`a/b.ts`, `dir/`, `a/b.java:12`), each once. */
export function planPaths(plan) {
  const out = new Set();
  for (const m of String(plan ?? '').matchAll(PATH)) out.add(m[1]);
  return [...out];
}

/** `git log --format=%x1e%H%x09%s --name-only` into [{sha, subject, files}]. */
export function parseLog(stdout) {
  return String(stdout ?? '').split('\x1e').map((chunk) => chunk.trim()).filter(Boolean).map((chunk) => {
    const [head, ...files] = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    const [sha, ...subject] = head.split('\t');
    return { sha, subject: subject.join('\t'), files };
  });
}

const touches = (file, path) => file === path || file.startsWith(`${path}/`);

/** The commits that make a checkpoint stale: a plan path touched, no sibling key in the subject. */
export function staleCommits(commits, { paths, siblings = [] }) {
  if (!paths.length) return [];
  const sibling = siblings.length ? new RegExp(`\\b(${siblings.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`) : null;
  return commits
    .filter((c) => !(sibling && sibling.test(c.subject)))
    .map((c) => ({ ...c, files: c.files.filter((f) => paths.some((p) => touches(f, p))) }))
    .filter((c) => c.files.length);
}

/**
 * The supervisor's read before a spawn: the checkpoint's base (recorded on first sight) and the external commits since.
 * `{base, stale: [{sha, subject, files}]}`, or null when there is no checkpoint or git cannot answer.
 */
export function checkStaleness({ unit, target, remote, stateFile, readJson, writeJson, git }) {
  const key = unit?.checkpoint?.key;
  if (!key || !target) return null;
  const tip = git(['rev-parse', '-q', '--verify', `${remote}/${target}`]);
  if (tip.status !== 0) return null;
  const bases = readJson(stateFile) ?? {};
  const base = bases[key] ?? tip.stdout.trim();
  if (!bases[key]) writeJson(stateFile, { ...bases, [key]: base });
  const paths = planPaths(unit.checkpoint.actionPlan);
  if (!paths.length || base === tip.stdout.trim()) return { base, stale: [] };
  const log = git(['log', '--format=%x1e%H%x09%s', '--name-only', `${base}..${remote}/${target}`, '--', ...paths]);
  if (log.status !== 0) return { base, stale: [] };
  return { base, stale: staleCommits(parseLog(log.stdout), { paths, siblings: unit.siblings ?? [] }) };
}
