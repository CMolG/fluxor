/**
 * Test spans of a session transcript (card://JAVA-1736, from JAVA-983): the stretches in which the
 * agent was running tests, so a long suite with the agent writing nothing is not counted as idle.
 * Pure: transcript lines in, spans out. Imports only node: builtins.
 */
// A full attestation measured 30-76 min; past this a "test" is a hang, not time worth imputing.
export const TEST_SPAN_MAX_MS = 2 * 60 * 60 * 1000;
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

export const time = (entry) => {
  const at = Date.parse(entry?.timestamp ?? '');
  return Number.isNaN(at) ? null : at;
};

const EXECUTES_TESTS = [
  /\bnode\s+(?:\S*\/)?scripts\/local-tests\.mjs\b/,
  /\bnode\s+(?:--\S+\s+)*--test\b/,
  /\bplaywright\s+test\b/,
  /\b(?:pnpm|npm|yarn)\b(?:\s+--?[\w-]+(?:[= ][^\s-]\S*)?)*\s+(?:run\s+)?test(?::\S+)?(?=\s|$|['"])/,
  /(?:^|[;&|'"(]\s*|\b(?:ba)?sh\s+)(?:\S*\/)?test-hooks\.sh\b/,
];
const MAVEN = /(?:^|[\s;&|'"(])(?:\S*\/)?mvnw?(?:\.cmd)?\b[^\n;&|]*?\s(?:test|verify|integration-test)(?=\s|$|['"])/;
const SKIPS_TESTS = /-DskipTests|-Dmaven\.test\.skip/;
const SEGMENT = /&&|\|\||[;\n]/;

const HEREDOC = /cat\s*>\s*(\S+)\s*<<-?\s*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n\s*\3\b/g;

/** `C:\x`, `C:/x`, `/mnt/c/x` and `/c/x` are one path. */
export function normalizePath(path) {
  return String(path)
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/^\/mnt\/([a-z])\//, '$1:/')
    .replace(/^\/([a-z])\//, '$1:/');
}

/** Whether a command EXECUTES a test runner, not merely mentions one (`cat scripts/local-tests.mjs`). */
function executesTests(text) {
  if (EXECUTES_TESTS.some((pattern) => pattern.test(text))) return true;
  return text.split(SEGMENT).some((part) => MAVEN.test(part) && !SKIPS_TESTS.test(part));
}

/**
 * Whether a shell command runs tests, directly or through a `.sh` script the session wrote itself.
 * @param written Map of normalized path -> the content last written there so far
 */
export function runsTests(command, written = new Map()) {
  const text = String(command ?? '');
  const own = new Map(written);
  for (const [, path, , , body] of text.matchAll(HEREDOC)) own.set(normalizePath(path), body);
  const bare = text.replace(HEREDOC, '');
  if (executesTests(bare)) return true;
  return [...bare.matchAll(/[^\s'"]+\.sh\b/g)].some(([path]) => {
    const body = own.get(normalizePath(path));
    return body !== undefined && executesTests(body);
  });
}

/** Task notifications name the call they close: `<tool-use-id>...</tool-use-id>`. */
const notified = (entry) =>
  [...JSON.stringify(entry.type === 'attachment' ? (entry.attachment?.prompt ?? '') : (entry.message?.content ?? '')).matchAll(/<tool-use-id>([^<]+)<\/tool-use-id>/g)].map((m) => m[1]);

/**
 * The spans in which the agent was running tests: [{start, end}] in ms, merged. A span runs from the
 * call to its tool_result, or for a background call to its task notification; with no close it runs to
 * the transcript's end. Every span is capped at TEST_SPAN_MAX_MS.
 */
export function testSpans(entries) {
  const closes = new Map();
  const notices = new Map();
  let last = 0;
  for (const entry of entries) {
    const at = time(entry);
    if (at === null) continue;
    last = Math.max(last, at);
    if (entry.type === 'attachment') {
      if (entry.attachment?.type === 'queued_command') {
        for (const id of notified(entry)) if (!notices.has(id)) notices.set(id, at);
      }
      continue;
    }
    if (entry.type !== 'user') continue;
    for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
      if (block?.type === 'tool_result' && !closes.has(block.tool_use_id)) closes.set(block.tool_use_id, at);
    }
    for (const id of notified(entry)) if (!notices.has(id)) notices.set(id, at);
  }
  const written = new Map();
  const spans = [];
  for (const entry of entries) {
    if (entry.type !== 'assistant') continue;
    const at = time(entry);
    for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
      if (block?.type !== 'tool_use') continue;
      if (block.name === 'Write' && block.input?.file_path) {
        written.set(normalizePath(block.input.file_path), String(block.input.content ?? ''));
      } else if (SHELL_TOOLS.has(block.name)) {
        if (at !== null && runsTests(block.input?.command, written)) {
          const close = (block.input.run_in_background ? notices : closes).get(block.id) ?? last;
          spans.push({ start: at, end: Math.min(Math.max(close, at), at + TEST_SPAN_MAX_MS) });
        }
        for (const [, path, , , body] of String(block.input?.command ?? '').matchAll(HEREDOC)) {
          written.set(normalizePath(path), body);
        }
      }
    }
  }
  const merged = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const tail = merged.at(-1);
    if (tail && span.start <= tail.end) tail.end = Math.max(tail.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}
