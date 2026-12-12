// The thin runner behind the coverage collector (JAVA-1604): finds the modules of the working tree,
// keys each by content, runs the instruments and hands `collect` the figures. Git, the filesystem and
// the process runner are injected. It measures the working tree only: a commit that is not HEAD
// cannot be measured, so its modules are reported not measured (`not-at-head`).
import { collect, mergeE2e, parseJacocoCsv, parseJacocoXml, parseLcov, parseVitestSummary, repoKeys, withUnitCombined } from './coverage.mjs';

const ROOT_FILES = ['javadaba-api/pom.xml', 'pnpm-lock.yaml', 'vitest.base.config.ts'];

/** `{ path, language }` of every Maven module, vitest package and node:test folder the tree declares. */
export function discover({ list, exists }) {
  const modules = [];
  for (const pom of list('javadaba-api', 'pom.xml')) modules.push({ path: pom.replace(/\/pom\.xml$/, ''), language: 'java' });
  for (const cfg of list('packages', 'vitest.config.ts')) modules.push({ path: cfg.replace(/\/vitest\.config\.ts$/, ''), language: 'ts' });
  for (const dir of ['scripts/test', 'packages/fluxor-market/skills/systema/tests']) if (exists(dir)) modules.push({ path: dir, language: 'node' });
  return modules;
}

/** Subtree hash of the module plus the root build files: equal keys mean equal figures. */
export function contentKey({ git, sha, path }) {
  const part = (p) => { try { return git(['rev-parse', `${sha}:${p}`]); } catch { return '-'; } };
  return [part(path), ...ROOT_FILES.map(part)].join(':');
}

/** `run(argv, {cwd})` -> `{ ok, readFile }`; one module's figures from the report the instrument wrote. */
export async function measureOne({ module: m, run, tmp, read, root = '' }) {
  const keyed = (files, prefix) => (files ? repoKeys(files, { prefix, root }) : null);
  if (m.language === 'java') {
    // The tier runner scans its cwd for tests and calls ./mvnw, so it runs from javadaba-api.
    const r = await run(['node', '../scripts/api-tier-run.mjs', 'fast', '-Dcoverage', '-pl', m.path.replace(/^javadaba-api\//, '')], { cwd: 'javadaba-api' });
    if (r.reason) return { reason: r.reason };
    const csv = read(`${m.path}/target/site/jacoco/jacoco.csv`);
    const xml = read(`${m.path}/target/site/jacoco/jacoco.xml`);
    return { failed: !r.ok, figures: csv ? parseJacocoCsv(csv) : null, files: xml ? keyed(parseJacocoXml(xml).files, `${m.path}/src/main/java/`) : null };
  }
  const out = `${tmp}/${m.path.replace(/\//g, '_')}`;
  if (m.language === 'ts') {
    const r = await run(['pnpm', 'exec', 'vitest', 'run', '--coverage.enabled', '--coverage.provider=v8', '--coverage.reporter=json-summary', '--coverage.reporter=lcovonly', `--coverage.reportsDirectory=${out}`], { cwd: m.path });
    if (r.reason) return { reason: r.reason };
    const json = read(`${out}/coverage-summary.json`);
    const info = read(`${out}/lcov.info`);
    return { failed: !r.ok, figures: json ? parseVitestSummary(json) : null, files: info ? keyed(parseLcov(info).files, `${m.path}/`) : null };
  }
  const r = await run(['node', '--test', '--experimental-test-coverage', '--test-reporter=lcov', `--test-reporter-destination=${out}.lcov`, m.path]);
  if (r.reason) return { reason: r.reason };
  const lcov = read(`${out}.lcov`);
  const parsed = lcov ? parseLcov(lcov) : null;
  return { failed: !r.ok, figures: parsed, files: keyed(parsed?.files, '') };
}

/** Minutes a step may take: `configured`, but at most `share` of the time left before `deadlineMs` (none set: `configured`). */
export const clampMinutes = ({ configured = 30, deadlineMs, now = Date.now(), share = 1 }) =>
  deadlineMs === undefined ? configured : Math.max(0, Math.min(configured, (share * (deadlineMs - now)) / 60_000));

/**
 * What a sweep may spend, read from its environment: `SYSTEMA_DEADLINE_MS` (the loop's sweep sets it) gives coverage at
 * most half the time left and mutation the rest; `AUTOLOOP_RUN_SHARE` (else `AUTOLOOP_SLOTS`) divides the cores.
 */
export function sweepBudgets({ env, config, now = Date.now(), cores = 1, deadlineMs = Number(env.SYSTEMA_DEADLINE_MS) || undefined }) {
  const slots = Number(env.AUTOLOOP_RUN_SHARE ?? env.AUTOLOOP_SLOTS ?? 1);
  return {
    coverageMinutes: clampMinutes({ configured: config.coverage?.budgetMinutes, deadlineMs, now, share: 0.5 }),
    mutationMinutes: clampMinutes({ configured: config.mutation?.budgetMinutes, deadlineMs, now }),
    threads: Math.max(1, Math.floor(cores / slots)),
  };
}

/** The `coverage-report` for `sha`. A `sha` that is not what the tree holds is reported not measured (`not-at-head`), reusing the baseline's matching rows. */
export async function coverageReport({ sha, head, git, list, exists, run, read, tmp, baseline, budgetMinutes = 30, now, sets, root }) {
  const atHead = sha === head;
  const modules = discover({ list, exists }).map((m) => ({ ...m, contentKey: contentKey({ git, sha, path: m.path }) }));
  return collect({ modules, baseline, budgetMs: atHead ? budgetMinutes * 60_000 : -1, spent: atHead ? 'budget' : 'not-at-head', now, sets, runOne: (m) => measureOne({ module: m, run, tmp, read, root }) });
}

const readJson = (read, file) => { try { return JSON.parse(read(file) ?? 'null'); } catch { return null; } };

/**
 * `coverageReport` with the unit line-set sidecar (JAVA-2730): the sets persist in `<cacheDir>/coverage-sets.json`
 * keyed by content key (pruned to the report's modules), so a reused unit row can still combine. E2E rows a
 * producer left in `<cacheDir>/e2e-rows.json` (`{ sha, path, files }` or `{ sha, path, measured: false, reason }`)
 * merge in when their `sha` is this report's; a row of another commit is ignored. Without rows a unit-only module's combined figure is its unit figure.
 */
export async function coverageWithSidecar({ cacheDir, read, write, ...args }) {
  const file = `${cacheDir}/coverage-sets.json`;
  const sets = readJson(read, file) ?? {};
  const report = await coverageReport({ ...args, read, sets });
  if (!report) return null;
  const keys = new Set(report.modules.map((m) => m.contentKey));
  const kept = Object.fromEntries(Object.entries(sets).filter(([k]) => keys.has(k)));
  write(file, JSON.stringify(kept));
  const rows = readJson(read, `${cacheDir}/e2e-rows.json`);
  // A row is bound to the commit it measured: one from another sha is a figure this sweep never took.
  const mine = Array.isArray(rows) ? rows.filter((r) => r.sha === args.sha) : [];
  return mine.length ? mergeE2e(report, mine, kept) : withUnitCombined(report);
}
