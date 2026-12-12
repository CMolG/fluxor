// Only the project's chosen worker files must match. Hooks and executable files are never
// installed or overwritten here. Their consent and distribution stay with the harness owner.
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function workerMismatch(ctx, slot) {
  const files = ctx.config.workerFiles ?? [];
  if (!Array.isArray(files)) return 'invalid workerFiles';
  for (const relative of files) {
    if (typeof relative !== 'string' || relative.split('/').some(s => !s || s === '.' || s === '..' || /[:\\\0]/.test(s)))
      return 'invalid workerFiles entry';
    try {
      const read = root => {
        const path = resolve(root, relative);
        if (realpathSync(path) !== join(realpathSync(root), relative)) throw new Error('Linked file');
        return readFileSync(path);
      };
      if (!read(ctx.fs(ctx.harness)).equals(read(ctx.fs(slot.worktree + '/.harness')))) return relative;
    } catch { return relative; }
  }
  return null;
}
