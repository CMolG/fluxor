// The thin runner behind duplication, cognitive complexity and debt (JAVA-1612). Process runner and
// file reads are injected. An instrument that fails or is missing is `{ measured: false, reason }`:
// its findings are absent and the views say "Not measured", never 0.
import { parsePmd, parseSonarjs } from './complexity.mjs';
import { withDebt } from './debt.mjs';
import { duplicationByModule, parseJscpd } from './duplication.mjs';
import { parseRatchet } from './health.mjs';

export const FINDING_CAP = 1500;
const DEFAULT_IGNORE = ['**/*.test.*', '**/*.spec.*', '**/e2e/**', '**/tests/**', '**/test/**', '**/generated/**', '**/target/**', '**/node_modules/**', '**/.next/**', '**/dist/**', '**/.mvn/**'];

const SCANNED = /\.(tsx?|java)$/;
const SKIPPED = /(\.test\.|\.spec\.|\/e2e\/|\/tests?\/|\/generated\/|\/target\/|\/node_modules\/|\/\.next\/|\/dist\/)/;

/** `[{ file, lines }]` of the TypeScript and Java files jscpd scans: the denominator of a module's duplication. */
export const sourceLines = ({ files, read }) => files
  .filter((f) => SCANNED.test(f) && !SKIPPED.test(`/${f}`))
  .map((file) => ({ file, lines: (read(file) ?? '').split('\n').length }));

const off = (reason) => ({ measured: false, reason });

async function duplication({ run, read, out, modulePaths, cfg, sources }) {
  const argv = ['pnpm', 'exec', 'jscpd', '--reporters', 'json', '--output', out, '--format', 'typescript,tsx,java',
    '--min-lines', String(cfg.minLines ?? 5), '--min-tokens', String(cfg.minTokens ?? 50), '--ignore', (cfg.ignore ?? DEFAULT_IGNORE).join(','), '.'];
  const r = await run(argv);
  if (r.reason) return { instrument: off(r.reason), findings: [], rows: {} };
  const text = read(`${out}/jscpd-report.json`);
  if (!text) return { instrument: off(r.ok ? 'jscpd wrote no report' : 'jscpd failed'), findings: [], rows: {} };
  return { instrument: { measured: true }, findings: parseJscpd(text, modulePaths), rows: duplicationByModule(text, modulePaths, sources()) };
}

async function sonarjs({ run, read, out, modulePaths, threshold }) {
  const file = `${out}/sonarjs.json`;
  const r = await run(['node', 'scripts/architecture.mjs', '--complexity', String(threshold), '--out', file]);
  if (r.reason) return { measured: off(r.reason), findings: [] };
  const text = read(file);
  if (!text) return { measured: off(r.ok ? 'no sonarjs output' : 'sonarjs pass failed'), findings: [] };
  return { measured: { measured: true }, findings: parseSonarjs(JSON.parse(text), modulePaths) };
}

const ruleset = (level) => `<?xml version="1.0"?>
<ruleset name="cognitive-complexity" xmlns="http://pmd.sourceforge.net/ruleset/2.0.0">
  <description>Cognitive complexity per method.</description>
  <rule ref="category/java/design.xml/CognitiveComplexity"><properties><property name="reportLevel" value="${level}"/></properties></rule>
</ruleset>`;

// PMD reports a score at or above its level and sonarjs one above its threshold: one more here keeps the two alike.
async function pmd({ run, read, write, root, javaModules, modulePaths, threshold, out }) {
  write(`${out}/cognitive-complexity.xml`, ruleset(threshold + 1));
  const r = await run(['./mvnw', '-q', '-Dcomplexity', `-Dcomplexity.ruleset=${out}/cognitive-complexity.xml`, 'pmd:pmd'], { cwd: 'javadaba-api' });
  if (r.reason) return { measured: off(r.reason), findings: [] };
  const xmls = javaModules.map((m) => read(`${m}/target/pmd.xml`)).filter(Boolean);
  if (!xmls.length) return { measured: off(r.ok ? 'no PMD report' : 'PMD failed'), findings: [] };
  return { measured: { measured: true }, findings: xmls.flatMap((x) => parsePmd(x, modulePaths, root)) };
}

const cap = (findings) => {
  const kept = [];
  const truncated = {};
  const seen = {};
  for (const f of findings) {
    seen[f.kind] = (seen[f.kind] ?? 0) + 1;
    if (seen[f.kind] <= FINDING_CAP) kept.push(f);
    else truncated[f.kind] = seen[f.kind] - FINDING_CAP;
  }
  return { kept, truncated };
};

/** `{ findings, instruments, duplication, truncated }` for the coverage-report; every finding has `debtMinutes`. */
export async function quality({ modulePaths, javaModules = [], ratchetText, run, read, write, root, tmp, config = {}, sources = () => [] }) {
  const threshold = config.complexity?.threshold ?? 15;
  const dup = await duplication({ run, read, out: `${tmp}/jscpd`, modulePaths, cfg: config.duplication ?? {}, sources });
  const ts = await sonarjs({ run, read, out: `${tmp}/sonarjs`, modulePaths, threshold });
  const java = await pmd({ run, read, write, root, javaModules, modulePaths, threshold, out: `${tmp}/pmd` });
  let ratchet = [];
  let ratchetInstrument = off('architecture.mjs --json did not run');
  try {
    if (ratchetText) { ratchet = parseRatchet(ratchetText, modulePaths); ratchetInstrument = { measured: true }; }
  } catch { ratchetInstrument = off('architecture.mjs --json unreadable'); }
  const all = withDebt([...ratchet, ...dup.findings, ...ts.findings, ...java.findings], config.debt);
  const { kept, truncated } = cap(all);
  return {
    findings: kept,
    instruments: { ratchet: ratchetInstrument, duplication: dup.instrument, 'complexity-ts': ts.measured, 'complexity-java': java.measured, 'dead-export': off('no knip collector runs') },
    duplication: dup.rows,
    truncated,
  };
}

/** The coverage-report with the quality figures merged in; each module row gains its `duplication`. */
export function mergeQuality(report, q) {
  return {
    ...report,
    findings: q.findings,
    instruments: q.instruments,
    ...(Object.keys(q.truncated).length ? { truncated: q.truncated } : {}),
    modules: report.modules.map((m) => (q.duplication[m.path] ? { ...m, duplication: q.duplication[m.path] } : m)),
  };
}
