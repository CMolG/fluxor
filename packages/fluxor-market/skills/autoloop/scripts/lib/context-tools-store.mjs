// Receipts for a worker: the original output of a test run (or a raw JSON result) is archived once, read-only, addressed
// by its sha256, in a slot-private folder that is never inside the checkout. Everything a worker sees afterwards (a
// focused view, a range, a delta between versions, a retention note) is derived from that original and never changes it.
import { stripVTControlCharacters } from 'node:util';
import { createHash } from 'node:crypto';
import { constants as osConstants, tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, readdirSync, realpathSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const REF = /^(sha256:)?([0-9a-f]{2,64})$/;
const MODES = ['pin', 'summary', 'drop'];
const MARK = '_autoloopRun';
const DETAIL_LINE = /^\s*(expected|actual|diff|stack|cause|error|code|operator)\s*:/i;
const REDACT = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})|((?:token|secret|passw(?:or)?d|api[_-]?key|authorization|bearer)["']?\s*[=:]\s*)\S+/gi;
/** A line as the worker's view shows it: secrets masked, long lines clipped. The archived original is never masked. */
const show = (l) => { const t = l.replace(REDACT, (m, key) => (key ? `${key}[redacted]` : '[redacted]')); return t.length > 300 ? `${t.slice(0, 299)}…` : t; };
const FAIL_LINE = /\b(fail(ed|ures?)?|error|assert\w*|exception|panic|traceback)\b|not ok|✖|✗|✘/i;
// Treat a status as evidence only for the complete line formats emitted by these reporters.
// Everything else, including a failure printed alongside a passing summary, gets the normal scan.
const PASS_LINE = /^(?:[ℹ#] fail 0|\[INFO\] Tests run: \d+, Failures: 0, Errors: 0, Skipped: 0(?:, Time elapsed: [\d.,]+ s -- in [\w.$-]+)?|(?:✔ .+|✓\s+\d+ \[.+?\] › .+) \(\d+(?:\.\d+)?(?:ms|s|m)\))$/;
const LINT_WARNING = /^(?:\d+:\d+\s+warning\s+.+|✖ \d+ problems? \(0 errors?, \d+ warnings?\))$/;
// Simulation reports give a verdict before the counters. A metric such as "failures avoided"
// is a label, while an explicit nonzero failure count still needs inspection.
const REPORT = /^(.{1,160}?)\s{2,}(GREEN|RED)\s{2,}\{([^{}]*)\}$/;
function counterVerdict(line) {
  if (!line.endsWith('}')) return null;
  const report = REPORT.exec(line);
  if (!report || FAIL_LINE.test(report[1])) return null;
  if (report[2] === 'RED') return 'RED';
  const counters = report[3];
  if (/(?:^|, )(?:failures?|errors?|violations?)=[1-9]/i.test(counters)) return 'RED';
  if (!/^[\w ,.-]+=\d+(?:, [\w ,.-]+=\d+)*$/.test(counters)) return null;
  return 'GREEN';
}
const CANCELLED = /^(?:ℹ|#) cancelled [1-9]\d*$/;
const DEFAULT_LINES = 200;
const VIEW_FAILURES = 40;

/** Where a slot keeps its receipts: under the state dir, per checkout and slot. */
export function slotRoot({ stateDir, slot, checkout }) {
  return join(stateDir, 'context', sha(resolve(checkout)).slice(0, 8), `slot-${slot}`);
}

const nearestReal = (p) => {
  let cur = resolve(p);
  const tail = [];
  for (;;) {
    try { return join(realpathSync(cur), ...tail.reverse()); } catch { /* climb */ }
    const parent = resolve(cur, '..');
    if (parent === cur) return resolve(p);
    tail.push(cur.slice(parent.length + 1));
    cur = parent;
  }
};

const lines = (text) => (text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/));

/** What a stored object says: its streams as text, its exit code and its failure lines. `readObj` loads a stream object by ref. */
function summarize(buf, readObj = () => '') {
  const raw = buf.toString('utf8');
  let doc;
  try { doc = JSON.parse(raw); } catch { return { kind: 'text', exitCode: null, failures: [], streams: { original: raw }, parsed: false }; }
  if (doc && doc[MARK]) {
    const stdout = doc.stdout ?? readObj(doc.stdoutRef);
    const stderr = doc.stderr ?? readObj(doc.stderrRef);
    // Both streams are scanned whatever the exit code: a suite can print a red and still exit 0.
    const { failures, warnings } = diagnostics(`${stderr}\n${stdout}`);
    return { kind: 'run', record: doc, exitCode: doc.exitCode, signal: doc.signal ?? null, timedOut: !!doc.timedOut, error: doc.error ?? null, failures, warnings,
      streams: { stdout, stderr, combined: `${stdout}${stderr}`, failures: failures.join('\n'), original: raw }, parsed: true };
  }
  const exitCode = [doc?.exitCode, doc?.exit_code, doc?.code].find((v) => Number.isInteger(v)) ?? null;
  const failures = [];
  for (const f of Array.isArray(doc?.failures) ? doc.failures : []) failures.push(typeof f === 'string' ? f : JSON.stringify(f));
  for (const t of Array.isArray(doc?.tests) ? doc.tests : []) {
    if (/^fail/i.test(String(t?.status ?? ''))) failures.push(`${t.name ?? '?'}: ${typeof (t.error ?? t.message) === 'string' ? (t.error ?? t.message) : JSON.stringify(t.error ?? t.message ?? 'failed')}`);
  }
  return { kind: 'json', exitCode, failures, streams: { original: JSON.stringify(doc, null, 2) + '\n', raw, failures: failures.join('\n') }, parsed: true };
}

/**
 * EVERY failure line of a text, with the indented block under it (a TAP/YAML `expected:`/`actual:` value, however deeply
 * nested or multiline, a stack, a diff). Nothing is capped here: the view shows some, the `failures` stream holds all.
 */
function diagnostics(text) {
  const warnings = [];
  const all = lines(text);
  const out = [];
  const indent = (l) => /^\s*/.exec(l)[0].length;
  for (let i = 0; i < all.length; i++) {
    const line = stripVTControlCharacters(all[i]).trim();
    if (LINT_WARNING.test(line)) { warnings.push(line); continue; }
    const verdict = counterVerdict(line);
    if (verdict === 'GREEN' || PASS_LINE.test(line)) continue;
    if (!verdict && !FAIL_LINE.test(line) && !DETAIL_LINE.test(line) && !CANCELLED.test(line)) continue;
    out.push(all[i].trimEnd());
    const base = indent(all[i]);
    while (i + 1 < all.length && all[i + 1].trim() !== '' && indent(all[i + 1]) > base) out.push(all[++i].trimEnd());
  }
  return { failures: out, warnings };
}

export function openStore({ root, checkout }) {
  const rootReal = nearestReal(root);
  const co = nearestReal(checkout);
  if (rootReal === co || rootReal.startsWith(co + sep)) throw new Error(`context store ${root} is inside the checkout ${checkout}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const dir = (n) => { const d = join(root, n); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };

  const hexOf = (ref) => {
    const m = REF.exec(String(ref ?? ''));
    if (!m) throw new Error(`invalid ref: ${ref}`);
    const hex = m[2];
    if (hex.length === 64) return hex;
    const sub = join(root, 'objects', hex.slice(0, 2));
    const hits = (existsSync(sub) ? readdirSync(sub) : []).filter((f) => f.startsWith(hex));
    if (hits.length > 1) throw new Error(`ambiguous ref ${ref}: ${hits.length} receipts match`);
    if (!hits.length) throw new Error(`unknown receipt: ${ref}`);
    return hits[0];
  };
  const objectPath = (ref) => {
    const hex = hexOf(ref);
    const p = join(root, 'objects', hex.slice(0, 2), hex);
    if (!existsSync(p)) throw new Error(`unknown receipt: ${ref}`);
    return p;
  };
  const put = (buf) => {
    const hex = sha(buf);
    const sub = dir(join('objects', hex.slice(0, 2)));
    const p = join(sub, hex);
    if (!existsSync(p)) writeFileSync(p, buf, { flag: 'wx', mode: 0o444 });
    return `sha256:${hex}`;
  };
  const load = (ref) => summarize(readFileSync(objectPath(ref)), (r) => readFileSync(objectPath(r), 'utf8'));

  const labelFile = (label) => join(dir('labels'), `${sha(label).slice(0, 16)}.jsonl`);
  const versions = (label) => {
    const f = labelFile(label);
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };

  const view = (s, ref, label, version) => {
    const head = s.error ? `exit none (${show(s.error)})` : s.timedOut ? 'exit none (timed out)' : s.signal ? `exit ${128 + (osConstants.signals[s.signal] ?? 0)} (${s.signal})` : `exit ${s.exitCode ?? '?'}`;
    const ok = s.exitCode === 0 && !s.failures.length && !s.timedOut && !s.error;
    const out = [`${head} | ${ok ? 'ok' : 'FAIL'} | ${label} v${version} | ${ref}`];
    if (s.kind === 'run') out.push(`stdout ${lines(s.streams.stdout).length} lines, stderr ${lines(s.streams.stderr).length} lines`);
    for (const warning of s.warnings?.slice(0, 3) ?? []) out.push('  ' + show(warning));
    if (s.warnings?.length > 3) out.push('  … more lint warnings in the original receipt');
    for (const f of s.failures.slice(0, VIEW_FAILURES)) out.push(`  ! ${show(f)}`);
    if (s.failures.length > VIEW_FAILURES) out.push(`  … ${s.failures.length - VIEW_FAILURES} more failure lines: worker-context.mjs read ${ref.slice(0, 19)} --stream failures --full`);
    if (!ok) out.push(`read more: worker-context.mjs read ${ref.slice(0, 19)} [--stream stdout|stderr|combined|failures] [--from N --to M | --full]`);
    return out.join('\n');
  };

  const record = (ref, label, s) => {
    const v = versions(label);
    const version = v.length + 1;
    appendFileSync(labelFile(label), `${JSON.stringify({ version, ref, label, at: new Date().toISOString(), exitCode: s.exitCode })}\n`);
    const ok = s.exitCode === 0 && !s.failures.length && !s.timedOut && !s.error;
    return { ref, label, version, exitCode: s.exitCode, ok, failures: s.failures, timedOut: !!s.timedOut, error: s.error ?? null,
      parsed: s.parsed, view: view(s, ref, label, version) };
  };

  return {
    root,
    objectPath,

    /** Runs `argv` without a shell, or archives raw `json` text; either way returns the receipt and a focused view. */
    capture({ argv, json, label, cwd, timeoutMs = 600_000 } = {}) {
      if (argv) {
        const started = Date.now();
        // The child writes straight to files: no pipe buffer to overflow, so output of any size is kept whole.
        const tmp = mkdtempSync(join(tmpdir(), 'autoloop-run-'));
        let r;
        let outBuf;
        let errBuf;
        try {
          const fds = ['out', 'err'].map((n) => openSync(join(tmp, n), 'w'));
          try { r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: ['ignore', fds[0], fds[1]], timeout: timeoutMs }); } finally { fds.forEach(closeSync); }
          outBuf = readFileSync(join(tmp, 'out'));
          errBuf = readFileSync(join(tmp, 'err'));
        } finally { rmSync(tmp, { recursive: true, force: true }); }
        const timedOut = r.error?.code === 'ETIMEDOUT';
        const doc = { [MARK]: 1, argv, cwd: cwd ?? process.cwd(), exitCode: r.status, signal: r.signal, timedOut,
          error: r.error && !timedOut ? r.error.message : null, stdoutRef: put(outBuf), stderrRef: put(errBuf),
          startedAt: new Date(started).toISOString(), durationMs: Date.now() - started };
        const ref = put(Buffer.from(JSON.stringify(doc)));
        return record(ref, label ?? argv.join(' ').slice(0, 120), load(ref));
      }
      if (typeof json !== 'string') throw new Error('capture needs argv or json');
      const ref = put(Buffer.from(json));
      return record(ref, label ?? 'json', summarize(Buffer.from(json)));
    },

    /** A stream of a receipt, whole or a 1-based inclusive line range. */
    read(ref, { stream, from, to, full } = {}) {
      const s = load(ref);
      const name = stream ?? (s.kind === 'run' ? 'combined' : 'original');
      const text = name === 'original' && s.kind === 'json' ? s.streams.raw : s.streams[name];
      if (typeof text !== 'string') throw new Error(`no stream ${name} in this receipt`);
      if (name === 'original') return { stream: name, text, total: lines(text).length };
      const all = lines(text);
      const start = Math.max(1, from ?? 1);
      const end = full ? all.length : Math.min(to ?? (from ? all.length : DEFAULT_LINES), all.length);
      const part = all.slice(start - 1, end);
      return { stream: name, text: part.join('\n'), total: all.length, from: start, to: start + part.length - 1, truncated: end < all.length };
    },

    verify(ref) {
      const p = objectPath(ref);
      return { ok: sha(readFileSync(p)) === p.split(sep).at(-1), path: p };
    },

    /** Lines added and removed between two versions of a label (default: the last two). */
    delta(label, { from, to } = {}) {
      const v = versions(label);
      if (!v.length) throw new Error(`unknown label: ${label}`);
      if (from === undefined && to === undefined && v.length < 2) throw new Error(`label ${label} needs two versions for a delta`);
      const a = from ?? v.length - 1;
      const b = to ?? v.length;
      const va = v.find((x) => x.version === a);
      const vb = v.find((x) => x.version === b);
      if (!va) throw new Error(`label ${label} has no version ${a}`);
      if (!vb) throw new Error(`label ${label} has no version ${b}`);
      const A = load(va.ref);
      const B = load(vb.ref);
      const names = [...new Set([...Object.keys(A.streams), ...Object.keys(B.streams)])]
        .filter((n) => n !== 'combined' && n !== 'raw' && !(n === 'original' && (A.kind === 'run' || B.kind === 'run')));
      const out = { label, from: a, to: b, fromRef: va.ref, toRef: vb.ref, exit: { from: A.exitCode, to: B.exitCode }, added: {}, removed: {}, unchanged: {} };
      let changed = A.exitCode !== B.exitCode;
      for (const n of names) {
        const count = new Map();
        for (const l of lines(A.streams[n] ?? '')) count.set(l, (count.get(l) ?? 0) + 1);
        const added = [];
        let common = 0;
        for (const l of lines(B.streams[n] ?? '')) {
          if (count.get(l) > 0) { count.set(l, count.get(l) - 1); common += 1; } else added.push(l);
        }
        const removed = lines(A.streams[n] ?? '').filter((l) => { const c = count.get(l) ?? 0; if (c > 0) { count.set(l, c - 1); return true; } return false; });
        out.added[n] = added;
        out.removed[n] = removed;
        out.unchanged[n] = common;
        if (added.length || removed.length) changed = true;
      }
      out.changed = changed;
      return out;
    },

    /** The worker's own choice of what to carry forward; the original stays exactly as it was. */
    retain(ref, { mode, note = '' } = {}) {
      if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
      const hex = objectPath(ref).split(sep).at(-1);
      const full = `sha256:${hex}`;
      appendFileSync(join(dir('notes'), `${hex}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), mode, note })}\n`);
      const short = full.slice(0, 19);
      const compactHint = mode === 'drop'
        ? `Drop the output of receipt ${short} from context; the original stays archived (worker-context.mjs read ${short}).`
        : `Keep: ${note || '(no note)'} [receipt ${short}${mode === 'pin' ? ', pinned' : ''}; original via worker-context.mjs read ${short}]`;
      return { ref: full, mode, note, compactHint };
    },

    notes(ref) {
      const f = join(root, 'notes', `${hexOf(ref)}.jsonl`);
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    },

    /** Test seam: corrupt an object the way an outside actor could, to prove `verify` notices. */
    __unsafeOverwriteForTest(ref, text) {
      const p = objectPath(ref);
      chmodSync(p, 0o644);
      writeFileSync(p, text);
      chmodSync(p, 0o444);
    },
  };
}
