// the watcher's version must move with its code, or `ensure` cannot tell a newer copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WATCHER_CODE_SHA256, WATCHER_VERSION } from '../scripts/lib/watcher/version.mjs';

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const text = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** watch.mjs and lib/watcher/**, version.mjs excluded: what a watcher install copies. */
function codeSha256() {
  const h = createHash('sha256').update(text(join(scripts, 'watch.mjs')));
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name !== 'version.mjs') h.update(name).update(text(p));
    }
  };
  walk(join(scripts, 'lib', 'watcher'));
  return h.digest('hex');
}

test('the watcher code and its recorded version move together', () => {
  assert.match(WATCHER_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(WATCHER_CODE_SHA256, codeSha256(),
    `watch.mjs or lib/watcher changed: bump WATCHER_VERSION and set WATCHER_CODE_SHA256 to ${codeSha256()}`);
});
