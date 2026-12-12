// Cognitive complexity findings (JAVA-1612) from sonarjs messages and PMD's XML report. Pure.
// The id carries the function's name, not its line, so a shift keeps it.
import { moduleOf } from './health.mjs';

const finding = ({ file, name, line, score, threshold, modulePaths }) => ({
  id: `complexity:${file}#${name}`,
  kind: 'complex-function',
  module: moduleOf(file, modulePaths),
  file,
  function: name,
  line,
  score,
  threshold,
});

/** Name of an anonymous function: `<anonymous>@<enclosing name or line>`. */
export const anonymousName = (enclosing, line) => `<anonymous>@${enclosing ?? line}`;

/** `[{ file, messages: [{ message, line, name?, enclosing? }] }]` from ESLint -> findings of the sonarjs rule. */
export function parseSonarjs(results, modulePaths = []) {
  return results.flatMap(({ file, messages }) =>
    messages.flatMap((m) => {
      const hit = /from (\d+) to the (\d+) allowed/.exec(m.message);
      if (!hit) return [];
      const name = m.name ?? anonymousName(m.enclosing, m.line);
      return [finding({ file, name, line: m.line, score: Number(hit[1]), threshold: Number(hit[2]), modulePaths })];
    }),
  );
}

/** PMD XML (`CognitiveComplexity` violations) -> findings. */
export function parsePmd(xml, modulePaths = [], root = '') {
  const out = [];
  for (const [, name, body] of xml.matchAll(/<file name="([^"]+)">([\s\S]*?)<\/file>/g)) {
    const file = root && name.startsWith(`${root}/`) ? name.slice(root.length + 1) : name;
    for (const [, attrs, text] of body.matchAll(/<violation ([^>]*)>([\s\S]*?)<\/violation>/g)) {
      const hit = /cognitive complexity of (\d+), current threshold is (\d+)/.exec(text);
      if (!hit) continue;
      const attr = (k) => new RegExp(`${k}="([^"]*)"`).exec(attrs)?.[1];
      const fn = attr('method') ?? attr('class') ?? '<anonymous>';
      out.push(finding({ file, name: fn, line: Number(attr('beginline')), score: Number(hit[1]), threshold: Number(hit[2]) - 1, modulePaths }));
    }
  }
  return out;
}
