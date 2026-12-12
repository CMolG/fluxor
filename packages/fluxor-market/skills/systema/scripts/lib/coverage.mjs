// Line and branch coverage per module, merged from three kinds of report (JAVA-1604, ADR 0045:
// coverage is observed, never a target). Pure: the runner that makes the reports is injected, so
// every function here is testable over fixture text. A module with no report, a red run or zero
// lines is "not measured" with its reason, never 0%.

const sum = (rows, key) => rows.reduce((n, row) => n + Number(row[key] ?? 0), 0);
const ratio = (covered, total) => ({ covered, total });

/** JaCoCo `jacoco.csv` text -> `{ lines, branches }` summed over every class row. */
export function parseJacocoCsv(text) {
  const [head, ...rows] = text.trim().split('\n');
  const cols = head.split(',');
  const at = (name) => cols.indexOf(name);
  const cells = rows.map((r) => r.split(','));
  const total = (missed, covered) => ({
    covered: cells.reduce((n, c) => n + Number(c[at(covered)] ?? 0), 0),
    total: cells.reduce((n, c) => n + Number(c[at(missed)] ?? 0) + Number(c[at(covered)] ?? 0), 0),
  });
  return { lines: total('LINE_MISSED', 'LINE_COVERED'), branches: total('BRANCH_MISSED', 'BRANCH_COVERED') };
}

/** Vitest's v8 `coverage-summary.json` text -> `{ lines, branches }` from its `total`. */
export function parseVitestSummary(text) {
  const total = JSON.parse(text).total ?? {};
  const pick = (m) => ratio(Number(m?.covered ?? 0), Number(m?.total ?? 0));
  return { lines: pick(total.lines), branches: pick(total.branches) };
}

/**
 * An lcov file (node's `--experimental-test-coverage` reporter, or vitest's) ->
 * `{ lines, branches, files }`: LF/LH, BRF/BRH, and the line sets per file (`DA:line,hits`) that the
 * e2e union needs (JAVA-2730). A file's `total` holds every instrumented line, `covered` the hit ones.
 */
export function parseLcov(text) {
  const lines = text.split('\n');
  const rows = lines.filter((l) => /^(LF|LH|BRF|BRH):/.test(l)).map((l) => l.split(':'));
  const of = (k) => rows.filter(([name]) => name === k).reduce((n, [, v]) => n + Number(v), 0);
  const files = {};
  let current = null;
  for (const l of lines) {
    if (l.startsWith('SF:')) current = files[l.slice(3).trim()] ??= { covered: [], total: [] };
    else if (current && l.startsWith('DA:')) {
      const [nr, hits] = l.slice(3).split(',').map(Number);
      current.total.push(nr);
      if (hits > 0) current.covered.push(nr);
    }
  }
  return { lines: ratio(of('LH'), of('LF')), branches: ratio(of('BRH'), of('BRF')), files };
}

/** JaCoCo `jacoco.xml` text -> `{ files }`, keyed `package/Source.java`, from its `<line nr mi ci>` rows. */
export function parseJacocoXml(xml) {
  const files = {};
  for (const pkg of xml.matchAll(/<package name="([^"]*)">([\s\S]*?)<\/package>/g)) {
    for (const src of pkg[2].matchAll(/<sourcefile name="([^"]*)">([\s\S]*?)<\/sourcefile>/g)) {
      const file = (files[`${pkg[1]}/${src[1]}`] = { covered: [], total: [] });
      for (const row of src[2].matchAll(/<line nr="(\d+)" mi="(\d+)" ci="(\d+)"/g)) {
        file.total.push(Number(row[1]));
        if (Number(row[3]) > 0) file.covered.push(Number(row[1]));
      }
    }
  }
  return { files };
}

/**
 * Re-keys a line-set map to repo-relative paths, the one spelling the unit and e2e sides share, so a
 * source both reach unions to one entry (JAVA-2730). An absolute key under `root` loses the root; a
 * relative key gains `prefix` (the folder its producer was relative to: a vitest package, or
 * `<module>/src/main/java` for JaCoCo's `package/Source.java`).
 */
export function repoKeys(files = {}, { prefix = '', root = '' } = {}) {
  const slashed = (p) => p.replace(/\\/g, '/');
  const base = slashed(root).replace(/\/$/, '');
  const key = (raw) => {
    const p = slashed(raw);
    if (base && p.startsWith(`${base}/`)) return p.slice(base.length + 1);
    return /^([a-zA-Z]:)?\//.test(p) ? p : `${prefix}${p.replace(/^\.\//, '')}`;
  };
  return Object.fromEntries(Object.entries(files).map(([path, set]) => [key(path), set]));
}

const unique = (a, b) => [...new Set([...a, ...b])].sort((x, y) => x - y);

/** The union of two line-set maps: a line counts once, however many sides reached it (never a sum). */
export function unionLines(unitFiles = {}, e2eFiles = {}) {
  const files = {};
  for (const path of new Set([...Object.keys(unitFiles), ...Object.keys(e2eFiles)])) {
    const u = unitFiles[path] ?? { covered: [], total: [] };
    const e = e2eFiles[path] ?? { covered: [], total: [] };
    const covered = unique(u.covered, e.covered);
    files[path] = { covered, total: unique(unique(u.total, e.total), covered) };
  }
  return files;
}

/**
 * `{ covered, total }` of a line-set map: the sum over its files, each line counted once (a repeated
 * line number in a producer's input never inflates it). A file key is the repo-relative path for e2e
 * producers (JAVA-2727, JAVA-2728); two spellings of one file would count twice.
 */
export function figure(files = {}) {
  const once = (lines) => new Set(lines).size;
  const all = Object.values(files);
  const covered = all.reduce((n, f) => n + once(f.covered), 0);
  const total = all.reduce((n, f) => n + once([...f.total, ...f.covered]), 0);
  return ratio(covered, total);
}

/**
 * Adds `e2e`, `combined` and `combinedSource` to each module the rows reach (JAVA-2730). A row is
 * `{ path, files }` or `{ path, measured: false, reason }`; `unitSets` maps a module's content key to
 * its unit line sets (the sidecar), so a reused unit row still combines. A side that was not
 * measured leaves its field absent, never 0.
 */
export function mergeE2e(report, rows, unitSets = {}) {
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const modules = report.modules.map((m) => {
    const row = byPath.get(m.path);
    if (!row) return m;
    if (row.measured === false || !row.files) return { ...m, e2eReason: row.reason ?? 'no report' };
    const e2e = figure(row.files);
    if (e2e.total === 0) return { ...m, e2eReason: 'no lines' };
    const unit = m.measured ? unitSets[m.contentKey] : null;
    if (m.measured && !unit) return { ...m, e2e: { lines: e2e }, combinedReason: 'no unit line sets' };
    const combined = unit ? figure(unionLines(unit, row.files)) : e2e;
    return { ...m, e2e: { lines: e2e }, combined: { lines: combined }, combinedSource: unit ? 'both' : 'e2e' };
  });
  return withUnitCombined({ ...report, modules });
}

/** A unit-only module's combined figure is its unit figure, and the row says so. */
export function withUnitCombined(report) {
  const unitOnly = (m) => m.measured && !m.combined && !m.e2e;
  return { ...report, modules: report.modules.map((m) => (unitOnly(m) ? { ...m, combined: { lines: m.lines }, combinedSource: 'unit' } : m)) };
}

/** One module's row. `figures` is a parser's output, or null when the run made no report. */
export function moduleRow({ path, language, figures, contentKey, failed, reason }) {
  const base = { path, language, contentKey, reused: false };
  if (reason) return { ...base, measured: false, reason };
  if (failed) return { ...base, measured: false, reason: 'red' };
  if (!figures) return { ...base, measured: false, reason: 'no report' };
  if (figures.lines.total === 0) return { ...base, measured: false, reason: 'no lines' };
  return { ...base, measured: true, lines: figures.lines, branches: figures.branches };
}

/**
 * A reused row keeps the unit fields only: an e2e or combined figure of the baseline was not measured
 * by this sweep, so it comes back through `mergeE2e` from a row of this sweep or not at all (JAVA-2730).
 */
function reusedRow({ path, language, contentKey, measured, lines, branches, reason }) {
  return { path, language, contentKey, measured, lines, branches, ...(reason ? { reason } : {}), reused: true };
}

/**
 * The modules to run, in order: changed modules first (their content key differs from the
 * baseline's, or the baseline has none), then the rest. A module whose key equals the baseline's
 * reuses its figures and is not run.
 */
export function plan({ modules, baseline }) {
  const known = new Map((baseline?.modules ?? []).map((m) => [m.path, m]));
  const reuse = [];
  const run = [];
  for (const m of modules) {
    const was = known.get(m.path);
    if (was?.measured && was.contentKey === m.contentKey) reuse.push(reusedRow(was));
    else run.push(m);
  }
  return { reuse, run };
}

/**
 * Runs `plan().run` inside the budget. `runOne(module)` returns `{ figures, failed, files? }`; `files` (the
 * unit line sets, JAVA-2730) goes into the `sets` sidecar by content key, never into the report. A module not
 * started when the budget is spent is "not measured" with the reason `budget`. `now` is injected.
 */
export async function collect({ modules, baseline, budgetMs, runOne, now = Date.now, sets = {}, spent = "budget" }) {
  const { reuse, run } = plan({ modules, baseline });
  const started = now();
  const rows = [...reuse];
  let redSuites = 0;
  for (const m of run) {
    if (now() - started >= budgetMs) {
      rows.push({ path: m.path, language: m.language, contentKey: m.contentKey, reused: false, measured: false, reason: spent });
      continue;
    }
    const { figures, failed, files, reason } = await runOne(m);
    if (files && !failed) sets[m.contentKey] = files;
    if (failed) redSuites += 1;
    rows.push(moduleRow({ ...m, figures, failed, reason }));
  }
  rows.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, modules: rows, redSuites };
}

/** The totals the Coverage view's tiles show: percentages over the measured modules, or null. */
export function totals(report) {
  const measured = report.modules.filter((m) => m.measured);
  const pct = (key) => {
    const total = sum(measured.map((m) => m[key]), 'total');
    return total === 0 ? null : Math.round((1000 * sum(measured.map((m) => m[key]), 'covered')) / total) / 10;
  };
  return { line: pct('lines'), branch: pct('branches'), measured: measured.length, notMeasured: report.modules.length - measured.length };
}
