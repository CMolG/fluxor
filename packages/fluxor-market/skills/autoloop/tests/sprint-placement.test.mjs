// card://JAVA-2647: rendered worker paths must reach the same work-start gate as the flow lab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderPrompt } from '../scripts/lib/supervisor.mjs';
import { composeTemplate } from '../scripts/lib/template.mjs';

const source = readFileSync(new URL('../prompt.md', import.meta.url), 'utf8');
const prompt = renderPrompt(composeTemplate(source, 'Project notes.'), {
  CLI: 'node autoloop.mjs', SLOTS: 4, TARGET: 'feat/control', PHASES: 'all',
  ENV_DOWN: '', IDLE_RETRY: 30, DONE_MARKER: '.done',
}).replace(/\s+/g, ' ');
const step = (n) => prompt.slice(prompt.indexOf(`${n}. **`), prompt.indexOf(`${n + 1}. **`));

for (const [path, n, needle] of [
  ['held or machine/account resume', 2, 'before resuming work'],
  ['fresh, fallback or beyond-sprint claim', 3, 'after a successful claim'],
  ['each action checkpoint', 5, 'before `cards.setCheckpoint'],
  ['each review checkpoint, including @review', 6, 'before reviewing each concrete checkpoint'],
]) {
  test(`${path} reaches sprint placement before work`, () => {
    assert.ok(step(n).includes('Sprint placement before work'), `${path} must invoke the shared gate`);
    assert.ok(step(n).includes(needle), `${path} must invoke it at work start`);
  });
}

test('placement uses the current card version, appends, retries fresh reads and never moves speculative picks', () => {
  for (const needle of ['sprints.list', 'cards.get', 'cards.setSprint', 'expectedVersion', 'omit `position`',
    'version conflict or sprint rollover', 'ownership is lost', 'no active sprint', 'unstarted siblings']) {
    assert.ok(prompt.includes(needle), `placement gate lacks ${needle}`);
  }
});

for (const path of ['../SKILL.md', '../../backlog/SKILL.md']) {
  test(`${path} documents placement at every concrete start`, () => {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    for (const needle of ['concrete card', 'resumed', 'checkpoint', 'active sprint', 'expectedVersion']) {
      assert.ok(text.includes(needle), `${fileURLToPath(new URL(path, import.meta.url))} lacks ${needle}`);
    }
  });
}
