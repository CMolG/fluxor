import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemaClient } from '../scripts/lib/client.mjs';

const cred = { token: 't', projectId: 'p', apiUrl: 'http://x' };
const ok = { ok: true, text: async () => '{"a":1}' };

test('a network error on a pooled socket is retried once', async () => {
  let calls = 0;
  const call = systemaClient(cred, async () => {
    if (++calls === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
    return ok;
  });
  assert.deepEqual(await call('GET', '/branches'), { a: 1 });
  assert.equal(calls, 2);
});

test('a second network error names the call and its cause', async () => {
  const call = systemaClient(cred, async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  });
  await assert.rejects(call('POST', '/snapshots'), /POST \/snapshots: fetch failed \(ECONNRESET\)/);
});

test('a non-2xx answer is not retried', async () => {
  let calls = 0;
  const call = systemaClient(cred, async () => (calls++, { ok: false, status: 400, text: async () => 'bad' }));
  await assert.rejects(call('POST', '/x', {}), /answered 400: bad/);
  assert.equal(calls, 1);
});
