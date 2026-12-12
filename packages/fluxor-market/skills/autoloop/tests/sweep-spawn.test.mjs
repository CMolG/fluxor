import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { liveDeps } from '../scripts/lib/supervisor.mjs';
import { branch, request, sweepFixture } from './sweep-fixture.mjs';

const options = { skip: process.platform === 'win32', timeout: 15_000 };

test('the supervisor drains stderr and records the fetched tip from a remote-only branch', options, async () => {
  const f = sweepFixture({ sweep: `node -e "process.stderr.write('x'.repeat(300000)); console.log(JSON.stringify({verdict:{domains:[]},tip:process.argv[4]}))" --` });
  try {
    assert.throws(() => f.git('-C', f.ctx.root, 'rev-parse', '--verify', 'refs/remotes/origin/' + branch));
    const deps = liveDeps(f.ctx);
    const id = request(1);
    const result = await deps.runSweep(deps.sweepLine({ requestId: id, branch }), { AUTOLOOP_SWEEP_REQUEST: id });
    assert.ok(result.stdout, JSON.stringify(result));
    assert.deepEqual(JSON.parse(result.stdout), { verdict: { domains: [] }, tip: f.tip });
    assert.equal(f.git('-C', `${f.scratch}/loop-sweep`, 'rev-parse', 'HEAD'), f.tip);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
});

test('a failed setup names the stderr tail', options, async () => {
  const f = sweepFixture({ setup: "echo 'setup blew up' >&2; exit 3" });
  try {
    const deps = liveDeps(f.ctx);
    const id = request(2);
    const result = await deps.runSweep(deps.sweepLine({ requestId: id, branch }), { AUTOLOOP_SWEEP_REQUEST: id });
    assert.match(result.error, /setup failed.*setup blew up/);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
});
