// Every branch guard distinguishes machine state from a card's work before restoring anything.
import { DEFAULTS } from './context.mjs';

function checked(git, args) {
  const result = git(args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim() || 'failed'}`);
  return result.stdout;
}

function equivalentPointer(git, path) {
  const raw = checked(git, ['diff', '--raw', '--no-abbrev', '--', path]);
  if (!/^:120000 100(?:644|755) /.test(raw)) return false;
  const indexed = checked(git, ['rev-parse', `:${path}`]).trim();
  return checked(git, ['hash-object', '--', path]).trim() === indexed;
}

function changes(git, syncOwned) {
  const entries = checked(git, ['status', '--porcelain', '-z', '--untracked-files=no']).split('\0');
  const work = [];
  const machine = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    // Staged edits, deletions and renames are never a session-start rewrite.
    const isPointer = path.split('/').pop() === 'CLAUDE.md';
    const owned = !isPointer && status === ' M' && syncOwned.includes(path);
    const pointer = isPointer && status === ' T' && equivalentPointer(git, path);
    (owned || pointer ? machine : work).push(owned || pointer ? path : entry);
    if (/[RC]/.test(status)) work.push(entries[++i]);
  }
  return { work, machine };
}

export function dirty(git, syncOwned = DEFAULTS.syncOwned) {
  return changes(git, syncOwned).work.join('\n');
}

/** Refuse all real work before restoring any machine state; a failed check never permits a switch. */
export function prepare(git, syncOwned, refusal) {
  try {
    const { work, machine } = changes(git, syncOwned ?? DEFAULTS.syncOwned);
    if (work.length) return refusal;
    for (const path of machine) checked(git, ['--literal-pathspecs', 'checkout', '--', path]);
    return null;
  } catch (error) {
    return error.message;
  }
}
