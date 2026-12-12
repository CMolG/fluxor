import { after } from 'node:test';
import { mkdtempSync as allocate, rmSync } from 'node:fs';

// card://JAVA-2573: shared fixtures outlive setup hooks, subtests, and child-process teardown.
const roots = [];
after(() => {
  for (const root of roots.reverse()) rmSync(root, { recursive: true, force: true });
});

export function mkdtempSync(prefix, options) {
  const root = allocate(prefix, options);
  roots.push(root);
  return root;
}
