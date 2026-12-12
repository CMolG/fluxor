import { mkdtempSync } from '../../../tools/test-fixtures/temp-dir.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unitContext } from '../scripts/officium-unit-context.mjs';

const PROJECT = '11111111-1111-1111-1111-111111111111';
function env(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'unit-context-'));
  const config = join(dir, 'backlog.json');
  writeFileSync(config, JSON.stringify({ project: { id: PROJECT }, apiUrl: 'https://officium.example' }));
  return { OFFICIUM_BACKLOG_CONFIG: config, BACKLOG_CONFIG: config, OFFICIUM_HEARTBEAT_TOKEN: 'ofhb_x', AUTOLOOP_CARD: 'PROJ-2@review', OFFICIUM_API_URL: 'https://officium.example/api', ...extra };
}

describe('officium-unit-context', () => {
  test('the CLI answers on a path through a linked directory', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'unit-context-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const linked = join(dir, 'scripts');
    symlinkSync(fileURLToPath(new URL('../scripts', import.meta.url)), linked, 'junction');
    const child = spawnSync(process.execPath, [join(linked, 'officium-unit-context.mjs')], {
      cwd: dir, env: { OFFICIUM_HEARTBEAT_TOKEN_FILE: join(dir, 'missing') }, encoding: 'utf8',
    });
    assert.equal(child.status, 1);
    assert.equal(JSON.parse(child.stdout).checkpoint, null);
  });

  test('asks the unit context of the held card with the token, and answers the pack and the checkpoint', async () => {
    const asked = [];
    const fetchImpl = async (url, init) => {
      asked.push([url, init.headers.authorization]);
      return { ok: true, json: async () => ({ unit: 'PROJ-2', epic: 'PROJ-2', pack: 'Files: a.ts', checkpoint: { key: 'PROJ-3', title: 'Parser', status: 'todo', description: 'D', actionPlan: 'P' } }) };
    };
    const out = await unitContext({ env: env(), fetchImpl });
    assert.equal(out.ok, true, out.reason);
    assert.match(asked[0][0], /\/officium\/v1\/projects\/11111111-1111-1111-1111-111111111111\/autoloop\/context\?card=PROJ-2%40review$/);
    assert.equal(asked[0][1], 'Bearer ofhb_x');
    assert.equal(out.pack, 'Files: a.ts');
    assert.deepEqual(out.checkpoint, { key: 'PROJ-3', title: 'Parser', status: 'todo', description: 'D', actionPlan: 'P' });
  });

  test('no card, no token or a refused call answers nulls with the reason', async () => {
    assert.equal((await unitContext({ env: env({ AUTOLOOP_CARD: '' }) })).reason, 'no AUTOLOOP_CARD');
    const refused = await unitContext({ env: env(), fetchImpl: async () => ({ ok: false, status: 403 }) });
    assert.deepEqual([refused.ok, refused.pack, refused.checkpoint, refused.reason], [false, null, null, 'server answered 403']);
  });

  test('the remediation keeps its plan rows, and a server with no plan field answers an empty one', async () => {
    const answer = (remediation) => unitContext({ env: env(), fetchImpl: async () => ({ ok: true, json: async () => ({ checkpoint: { key: 'PROJ-3' }, remediation }) }) });
    const row = { finding: 'F1', fix: 'f', test: 't', check: 'c' };
    assert.deepEqual((await answer({ severity: 'P1', reasons: [], findings: 'x', plan: [row] })).remediation.plan, [row]);
    assert.deepEqual((await answer({ severity: 'P1', reasons: [], findings: 'x' })).remediation.plan, []);
  });
});
