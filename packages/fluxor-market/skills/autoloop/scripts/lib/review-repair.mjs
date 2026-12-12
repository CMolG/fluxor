// The detached merge is the baseline. Only a separate, measured and tested commit may replace it.
import { preserveLiteralAssertions } from './review-assertions.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepare } from './tracked-changes.mjs';

export const TEST_FINDING = 'tests-missing-or-red';
const refused = (error) => ({ code: 1, error });
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const ineligiblePath = /(?:^|\/)(?:\.[^/]+|node_modules|dist|target|build|coverage|playwright-report|__snapshots__|ops)(?:\/|$)|(?:^|\/)(?:[^/]*lock\.(?:json|ya?ml)|yarn\.lock|Cargo\.lock|go\.sum|package\.json|pom\.xml|Jenkinsfile|Dockerfile|AGENTS\.md|CLAUDE\.md|[^/]*baseline[^/]*|[^/]+\.config\.[^/]+)$|\.(?:snap|tsbuildinfo)$|[\x00-\x1f\x7f]/i;

function checked(result, operation) {
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || operation + ' failed');
  return result.stdout;
}
const rev = (ctx, ref) => checked(ctx.git(['rev-parse', '--verify', ref]), 'git rev-parse').trim();
const gitDir = (ctx) => checked(ctx.git(['rev-parse', '--absolute-git-dir']), 'git rev-parse').trim();
const session = (ctx) => process.env.AUTOLOOP_SESSION_ID || process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID || gitDir(ctx);
const anchorFile = (ctx) => ctx.fs(gitDir(ctx) + '/autoloop-review.json');
function sharedFile(ctx, kind, options, source) {
  const dir = ctx.fs(ctx.stateDir + '/review-repairs');
  mkdirSync(dir, { recursive: true });
  return join(dir, kind + '-' + digest(options.remote, kind === 'author' ? null : options.target, options.key, source) + '.json');
}
function read(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function save(file, value) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

export function recordAuthor(ctx, options) {
  const source = rev(ctx, 'refs/heads/wt/' + options.key);
  const file = sharedFile(ctx, 'author', options, source);
  save(file, [...new Set([...(read(file) ?? []), session(ctx)])]);
}

export function beginReview(ctx, options, merge, control) {
  const source = rev(ctx, merge.sha);
  save(anchorFile(ctx), { key: options.key, remote: options.remote, target: options.target, source,
    published: merge.source === options.remote + '/wt/' + options.key, base: rev(ctx, 'HEAD'), control, session: session(ctx) });
}

function anchor(ctx, options) {
  const receipt = read(anchorFile(ctx));
  if (receipt && (receipt.key !== options.key || receipt.remote !== options.remote || receipt.target !== options.target))
    throw new Error('The active integration belongs to a different card or target. Merge the selected card first.');
  return receipt;
}

function measure(ctx, base, tree) {
  const diff = (flag) => checked(ctx.git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', flag, '-z', base, tree]), 'git diff');
  const files = [];
  let additions = 0, deletions = 0;
  for (const row of diff('--numstat').split('\0').filter(Boolean)) {
    const match = /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(row);
    if (!match) throw new Error('Binary changes are outside a review repair.');
    const [, added, removed, path] = match;
    if (ineligiblePath.test(path)) throw new Error('Outside review repair scope: ' + path);
    additions += Number(added);
    deletions += Number(removed);
    files.push(path);
  }
  const raw = diff('--raw').split('\0');
  for (let i = 0; i < raw.length - 1; i += 2) {
    // Limit repairs to additions and edits of regular text files, with no executable-bit changes.
    const [before, after] = raw[i].slice(1).split(' ');
    if (!(after === '100644' || after === '100755') || (before !== after && !(before === '000000' && after === '100644')))
      throw new Error('File deletions, links and mode changes are outside a review repair.');
  }
  if (!files.length || additions + deletions === 0 || files.length > 3 || additions + deletions > 80)
    throw new Error('Review repair is ' + files.length + ' files and ' + (additions + deletions) + ' lines. The limit is 3 files and 80 added plus deleted lines.');
  return { files, additions, deletions };
}

// A language-neutral line diff cannot prove assertion equivalence. Existing test files
// stay byte-for-byte intact. The supported Node assertion subset has literal expectations,
// so changes to an imported expected-value helper cannot silently redefine the contract.
// Node discovers test.*, test-*, *-test, *_test and *.test in JS and TS forms.
// Keep the broader project test conventions too, refusing unsupported grammars.
const testPath = (p) => /(?:^|\/)(?:tests?|__tests__|specs?)(?:\/|$)|(?:^|\/)(?:test(?:-[^/]*)?|[^/]+[._-]test)\.(?:[cm]?[jt]s)$|(?:\.test|\.spec|Tests?|IT)\.[^/]+$/i.test(p);
function checkTestEdits(ctx, base, tree, files, inputs) {
  const show = (ref, path) => ctx.git(['show', ref + ':' + path]);
  for (const path of files.filter(testPath)) {
    if (show(base, path).status === 0)
      throw new Error('Review repairs preserve existing assertions: existing test files are immutable. Add a new test instead.');
  }
  const tests = checked(ctx.git(['ls-tree', '-r', '--name-only', '-z', tree]), 'git ls-tree').split('\0').filter(testPath);
  for (const input of inputs.map((path) => path.replace(/^\.\//, '').replace(/\/$/, ''))) {
    if (!tests.includes(input) && !tests.some((path) => path.startsWith(input + '/')))
      throw new Error('Unsupported or untracked test input. Select tracked test files or their directories.');
  }
  for (const path of tests) {
    const source = checked(show(tree, path), 'git show');
    if (/\.(?:skip|todo|only|fails|fixme)\s*\(|@(?:Disabled|Ignore|Skip)|\b(?:xit|xdescribe|xfail|GTEST_SKIP)\b|\bskip\s*:\s*true/.test(source))
      throw new Error('Review repairs preserve existing assertions and run every affected test.');
    preserveLiteralAssertions(source);
  }
}

function cleanCandidate(ctx) {
  const disturbed = prepare(ctx.git, ctx.config.syncOwned, 'The worktree has uncommitted changes.');
  if (disturbed) throw new Error(disturbed);
  if (checked(ctx.git(['ls-files', '--others', '--exclude-standard', '-z']), 'git ls-files'))
    throw new Error('Untracked sources can change what the tests run. Keep the patch in ignored scratch or outside the worktree.');
}

function isTestCommand(command) {
  // Wrappers and other runners lack an execution-result adapter. Fail closed rather
  // than treating a successful discovery, dry-run, or skipped build as a test proof.
  const [runner, mode, ...files] = command;
  return runner?.split(/[\\/]/).pop() === 'node' && mode === '--test' &&
    files.every((file) => file && !file.startsWith('-') && !file.startsWith('/') &&
      !/[\\:*?{}\[\]]/.test(file) && !file.split('/').includes('..'));
}

function passedNodeTests(output) {
  const count = (name) => {
    const matches = [...output.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gm'))];
    return matches.length === 1 ? Number(matches[0][1]) : NaN;
  };
  return count('tests') > 0 && count('pass') === count('tests') &&
    ['fail', 'cancelled', 'skipped', 'todo'].every((name) => count(name) === 0);
}

function candidateTree(ctx, base, patch) {
  // An isolated index lets every denied patch leave the original worktree and index intact.
  const index = gitDir(ctx) + '/review-index-' + randomUUID();
  const options = { env: { ...process.env, GIT_INDEX_FILE: index }, names: ['GIT_INDEX_FILE'] };
  try {
    checked(ctx.git(['read-tree', base], options), 'git read-tree');
    checked(ctx.git(['apply', '--cached', '--whitespace=error', '--', patch], options), 'git apply');
    return checked(ctx.git(['write-tree'], options), 'git write-tree').trim();
  } finally { rmSync(ctx.fs(index), { force: true }); }
}

function sameRemoteHeads(ctx, review) {
  const author = 'refs/heads/wt/' + review.key, control = 'refs/heads/' + review.target;
  const listed = checked(ctx.git(['ls-remote', '--heads', review.remote, author, control]), 'git ls-remote');
  const heads = new Map(listed.trim().split('\n').map((line) => line.split('\t').reverse()));
  if (heads.get(author) !== review.source || heads.get(control) !== review.control)
    throw new Error('The published card or control branch moved. Return the finding for a fresh review.');
}

export function repair(ctx, options, { reason, patch, command, gate }) {
  const review = anchor(ctx, options);
  if (!review?.published || review.session !== session(ctx) || ctx.git(['symbolic-ref', '-q', 'HEAD']).status === 0 ||
      (read(sharedFile(ctx, 'author', options, review.source)) ?? []).includes(session(ctx)))
    return refused('A repair needs an independent session on the clean, detached merge of the published card.');
  if (process.env.AUTOLOOP_TOOL_TIER && process.env.AUTOLOOP_TOOL_TIER !== 'write')
    return refused('This session has read-only tools. Send the finding back.');
  const file = sharedFile(ctx, 'attempt', options, review.source);
  try { writeFileSync(file, JSON.stringify({ base: review.base, session: review.session }), { flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return refused('The repair attempt for this published revision was already used.'); throw error; }
  if (reason !== TEST_FINDING || !patch || !command.length)
    return refused('Supply the sole tests-missing-or-red finding, one patch, and the affected test command.');
  if (!isTestCommand(command)) return refused('Run the affected test suite with direct node --test. Other runners lack execution-result validation.');
  cleanCandidate(ctx);
  if (rev(ctx, 'HEAD') !== review.base)
    return refused('The merged worktree changed before the repair.');
  sameRemoteHeads(ctx, review);
  const tree = candidateTree(ctx, review.base, patch);
  const budget = measure(ctx, review.base, tree);
  checkTestEdits(ctx, review.base, tree, budget.files, command.slice(2));
  const candidate = checked(ctx.git(['commit-tree', tree, '-p', review.base, '-m', 'Repair the isolated test finding (' + options.key + ')']), 'git commit-tree').trim();
  const answer = gate(candidate);
  if (answer.error || answer.held) return { code: answer.held ? 5 : 1, error: answer.error || 'Protected paths require a person.', request: answer.request };
  checked(ctx.git(['switch', '--no-overwrite-ignore', '--detach', candidate]), 'git switch');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // A nested Node test runner otherwise skips its suite and exits zero.
  const result = ctx.run(command[0], ['--test', '--test-reporter=tap', ...command.slice(2)], { cwd: ctx.root, env });
  const output = result.stdout + result.stderr;
  if (result.status !== 0 || !passedNodeTests(output)) return { code: 1, error: 'Affected tests failed or lack nonempty passing execution evidence. Send the finding and output back.', command, output: output.slice(-4096), ...budget };
  cleanCandidate(ctx);
  if (rev(ctx, 'HEAD') !== candidate || ctx.git(['symbolic-ref', '-q', 'HEAD']).status === 0)
    return refused('The check changed the candidate. A clean, verified commit is required.');
  const proof = { base: review.base, session: review.session, head: candidate, source: review.source, command, ...budget };
  save(file, proof);
  return { code: 0, ...proof };
}

// A receipt on a new integration also prevents an ordinary push of an unverified reviewer edit.
export function beforePush(ctx, options) {
  const review = anchor(ctx, options);
  if (!review) return {}; // Integrations started by an older installed worker.
  const proof = read(sharedFile(ctx, 'attempt', options, review.source));
  const head = rev(ctx, 'HEAD');
  if (!proof && head === review.base) return {};
  if (!proof?.head || head !== proof.head || proof.base !== review.base || proof.session !== review.session)
    throw new Error('This review has no passing check for the current commit. Return it to the implementer.');
  sameRemoteHeads(ctx, review);
  cleanCandidate(ctx);
  return { verifiedRepair: proof.head, repairSource: review.source, repairControl: review.control };
}
