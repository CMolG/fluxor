import assert from 'node:assert/strict';
import { test } from 'node:test';

import { snapshot } from '../scripts/lib/baseline.mjs';
import { collectGraph } from '../scripts/lib/graph.mjs';
import { readCompose } from '../scripts/lib/graph-compose.mjs';

const POM = (id, deps = []) => `<project><parent><artifactId>root</artifactId></parent><artifactId>${id}</artifactId><dependencies>${deps.map((d) => `<dependency><artifactId>${d}</artifactId></dependency>`).join('')}</dependencies></project>`;
const COMPOSE = `services:
  db:
    image: postgres:16
  cache:
    image: redis:7 # a comment
  api:
    image: api:latest
    depends_on:
      db:
        condition: service_healthy
      - ignored
  web:
    image: nginx
    depends_on: [api, cache]
`;

const files = {
  'javadaba-api/contexts/seo/pom.xml': POM('seo', ['kernel']),
  'javadaba-api/contexts/kernel/pom.xml': POM('kernel'),
  'dc.yml': COMPOSE,
};
const fs = {
  list: (d) => (d === 'javadaba-api/contexts' ? ['seo', 'kernel', 'broken'] : (() => { throw new Error('ENOENT'); })()),
  read: (f) => files[f] ?? (() => { throw new Error('ENOENT'); })(),
};
const topology = {
  '@javadaba/ui': { dir: 'packages/ui', deps: [], groups: [] },
  '@javadaba/officium': { dir: 'packages/apps/officium', deps: ['@javadaba/ui', '@javadaba/ghost'], groups: ['app'] },
};

test('kinds, groups, edges and fan-in/out across the three sources', () => {
  const g = collectGraph({ topology, fs, composeFiles: ['dc.yml', 'missing.yml'], git: () => '', sha: 'x' });
  const kind = Object.fromEntries(g.nodes.map((n) => [n.id, n.kind]));
  assert.equal(kind['@javadaba/officium'], 'app');
  assert.equal(kind['@javadaba/ui'], 'service');
  assert.equal(kind['compose:db'], 'database');
  assert.equal(kind['compose:web'], 'server');
  assert.ok(g.edges.some((e) => e.from === 'api:seo' && e.to === 'api:kernel'));
  assert.ok(g.edges.some((e) => e.from === 'compose:web' && e.to === 'compose:cache'));
  assert.ok(!g.edges.some((e) => e.to === '@javadaba/ghost'), 'an edge to an unknown node is dropped');
  assert.deepEqual([g.meta['api:kernel'].fanIn, g.meta['api:seo'].fanOut], [1, 1]);
  assert.ok(g.problems.some((p) => p.includes('missing.yml')) && g.problems.some((p) => p.includes('broken')));
  assert.ok(g.nodes.every((n) => g.groups.some((x) => x.id === n.group)));
});

test('a context whose poms sit in submodules gets its edges and no problem', () => {
  const nested = {
    'javadaba-api/contexts/billing/billing-application/pom.xml': POM('billing-application', ['billing-domain', 'kernel-domain']),
    'javadaba-api/contexts/billing/billing-domain/pom.xml': POM('billing-domain'),
    'javadaba-api/contexts/kernel/kernel-domain/pom.xml': POM('kernel-domain'),
  };
  const dirs = { 'javadaba-api/contexts': ['billing', 'kernel'], 'javadaba-api/contexts/billing': ['billing-application', 'billing-domain'], 'javadaba-api/contexts/kernel': ['kernel-domain'] };
  const nfs = { list: (d) => dirs[d] ?? (() => { throw new Error('ENOENT'); })(), read: (f) => nested[f] ?? (() => { throw new Error('ENOENT'); })() };
  const g = collectGraph({ topology: {}, fs: nfs });
  assert.deepEqual(g.edges, [{ from: 'api:billing', to: 'api:kernel' }]);
  assert.deepEqual(g.problems, []);
});

test('the compose reader takes list and map depends_on', () => {
  const api = readCompose(COMPOSE).services.find((s) => s.name === 'api');
  assert.deepEqual(api.dependsOn, ['db', 'ignored']);
  assert.deepEqual(readCompose(COMPOSE).services.find((s) => s.name === 'web').dependsOn, ['api', 'cache']);
});

test('tree hashes come from one git call', () => {
  const calls = [];
  const git = (a) => { calls.push(a); return '040000 tree abc123\tpackages/ui'; };
  const g = collectGraph({ topology, fs, git, sha: 'x' });
  assert.equal(g.meta['@javadaba/ui'].tree, 'abc123');
  assert.equal(calls.length, 1);
});

test('an oversized graph drops descriptions, then the compose layer, and says so', () => {
  const big = { 'p': { dir: 'packages/p', deps: [], groups: [] } };
  const bigFs = { list: () => { throw new Error('x'); }, read: () => `services:\n${Array.from({ length: 4000 }, (_, i) => `  ${'s'.repeat(300)}${i}:\n    image: x`).join('\n')}\n` };
  const g = collectGraph({ topology: big, fs: bigFs, composeFiles: ['c.yml'] });
  assert.deepEqual(g.trimmed, ['descriptions', 'compose']);
  assert.deepEqual(g.nodes.map((n) => n.id), ['p']);
});

test('a snapshot carries the graph artifact, and a failing collector skips only it', async () => {
  const submits = [];
  const call = async (m, path, body) => {
    if (path === '/snapshots') return { snapshot: { id: 's', status: 'RUNNING' }, reused: false };
    if (path.endsWith(':submit')) submits.push(body);
    return { id: 's', status: 'COMPLETED' };
  };
  const git = (a) => (a[1].endsWith('^{tree}') ? 't' : 'a'.repeat(40));
  const readAttestation = () => '{}';
  await snapshot({ ref: 'HEAD', git, call, readAttestation, machine: 'm', graph: () => ({ nodes: [] }) });
  await snapshot({ ref: 'HEAD', git, call, readAttestation, machine: 'm', graph: () => { throw new Error('boom'); } });
  assert.deepEqual(submits[0].artifacts.map((a) => a.kind), ['test-facts', 'graph']);
  assert.deepEqual(submits[1].artifacts.map((a) => a.kind), ['test-facts']);
});
