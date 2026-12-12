import { lstatSync } from 'node:fs';

// Git's push protocol has no compare-only ref command: an up-to-date author ref is
// omitted from the wire, even in an atomic push. A local bare remote can instead
// verify that ref and update control under one reference transaction. Other
// transports must return the repair to its implementer until they offer that gate.
// update-ref does not run receive-pack's policy or notification hooks. Refuse
// configured receive behavior instead of claiming dry-run exercised those gates.
function unsupportedPolicy(git, url, checked, remote, fs) {
  const receiver = git(['config', '--get-all', 'remote.' + remote + '.receivepack']);
  if (receiver.status !== 1) {
    checked(receiver);
    return 'A custom receive-pack command is unsupported for atomic repair publication.';
  }
  const config = git(['--git-dir=' + url, 'config', '--get-regexp', '^(receive|transfer|extensions)\\.']);
  if (config.status !== 1) {
    checked(config);
    if (config.stdout.trim()) return 'Remote receive configuration is unsupported for atomic repair publication.';
  }
  for (const hook of ['pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update', 'push-to-checkout', 'reference-transaction']) {
    // receive-pack runs in the receiver, so a relative core.hooksPath starts there.
    const path = checked(git(['-C', url, '--git-dir=' + url, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks/' + hook]));
    try { lstatSync(fs(path)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    return 'Remote receive policy hook ' + hook + ' is unsupported for atomic repair publication.';
  }
  return null;
}

export function publishRepair(git, { remote, target, key, verifiedRepair: head, repairSource: source, repairControl: control, fs = (path) => path }) {
  const refused = (error) => ({ code: 1, error });
  const checked = (result) => {
    if (result.status !== 0) throw new Error(result.stderr.trim() || 'Repair publication failed.');
    return result.stdout.trim();
  };
  const authorRef = 'refs/heads/wt/' + key, controlRef = 'refs/heads/' + target;
  if ([authorRef, controlRef].some((ref) => git(['check-ref-format', ref]).status !== 0))
    return refused('Invalid review branch reference.');
  const urls = checked(git(['remote', 'get-url', '--push', '--all', remote])).split('\n');
  if (urls.length !== 1) return refused('Multiple push destinations are unsupported for atomic repair publication.');
  const [url] = urls;
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(url) ||
      checked(git(['--git-dir=' + url, 'rev-parse', '--is-bare-repository'])) !== 'true')
    return refused('This remote has no atomic author-ref verification. Return the repair to the implementer.');
  if (git(['merge-base', '--is-ancestor', control, head]).status !== 0)
    return refused('The verified repair does not retain control history.');
  const policy = unsupportedPolicy(git, url, checked, remote, fs);
  if (policy) return refused(policy + ' Return the repair to the implementer.');
  // Exercise only the client pre-push gate without publishing a ref. A hook may
  // advance either branch here; the transaction below must then refuse atomically.
  const preflight = git(['push', '--dry-run', remote, head + ':' + controlRef]);
  if (preflight.status !== 0) return refused(preflight.stderr.trim());
  const root = checked(git(['rev-parse', '--show-toplevel']));
  checked(git(['--git-dir=' + url, 'fetch', '--no-write-fetch-head', '--no-tags', root, head]));
  const changedPolicy = unsupportedPolicy(git, url, checked, remote, fs);
  if (changedPolicy) return refused(changedPolicy + ' Return the repair to the implementer.');
  const transaction = ['start', 'verify ' + authorRef + ' ' + source,
    'update ' + controlRef + ' ' + head + ' ' + control, 'prepare', 'commit', ''].join('\n');
  const result = git(['--git-dir=' + url, 'update-ref', '--stdin'], { input: transaction });
  if (result.status !== 0)
    return refused('Published author or control moved, or the ref transaction failed. Return for fresh verification. ' + result.stderr.trim());
  return { code: 0, attempts: 1, head, source, control, publication: 'atomic-ref-transaction' };
}
