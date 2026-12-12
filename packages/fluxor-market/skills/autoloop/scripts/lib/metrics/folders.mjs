// The slots' Claude Code transcript folders, named from the loop's own config: a slot's worktree is
// `<worktreeRoot>/<worktreePrefix><n>` and Claude Code keeps its sessions in `~/.claude/projects/<cwd with every
// character outside [A-Za-z0-9] turned into "-">`, so a folder belongs to the loop when its name ends in
// the sanitized `<last segment of worktreeRoot>/<worktreePrefix><n>`.
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const sanitize = (text) => text.replace(/[^A-Za-z0-9]/g, '-');

export function loopFolders({ worktreeRoot = '~/wt', worktreePrefix = 'loop-' } = {}, env = process.env) {
  const last = worktreeRoot.split('/').filter(Boolean).at(-1) ?? '';
  const stem = sanitize(`${last}/${worktreePrefix}`);
  const root = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  try {
    return readdirSync(root)
      .filter((name) => new RegExp(`(^|-)${stem}\\d+$`).test(name))
      .map((name) => join(root, name));
  } catch {
    return [];
  }
}
