// The `graph` collector: workspace packages, API contexts and compose services in the system-design
// map's JSON shape, plus `meta` (path, fanIn, fanOut, tree) keyed by node id, which `parseSystemDesign` ignores.
// Everything is injected (topology JSON, directory reads, git), so the tests need no checkout.
import { readCompose, kindOfImage } from './graph-compose.mjs';
import { readModulePoms } from './graph-api.mjs';

const MAX_BYTES = 1024 * 1024;
const APP_DIRS = /^(packages\/apps\/|javadaba-landing|javadaba-web-os)/;

/** `{ groups, nodes, edges, meta, problems, trimmed }`. `fs` = { list(dir), read(path) }; `topology` = topology.py graph's object. */
export function collectGraph({ topology, fs, composeFiles = [], git, sha }) {
  const groups = new Map([['packages', 'Packages'], ['api', 'API contexts'], ['infra', 'Infrastructure']]);
  const nodes = [];
  const edges = [];
  const meta = {};
  const problems = [];
  const add = (node, path) => { nodes.push(node); meta[node.id] = { path, fanIn: 0, fanOut: 0, tree: null }; };

  for (const [name, p] of Object.entries(topology ?? {})) {
    const g = p.groups?.[0] ?? 'packages';
    if (!groups.has(g)) groups.set(g, g);
    add({ id: name, label: name.replace(/^@javadaba\//, ''), kind: APP_DIRS.test(p.dir) ? 'app' : 'service', group: g }, p.dir);
    for (const d of p.deps ?? []) edges.push({ from: name, to: d });
  }

  const poms = {};
  for (const root of ['javadaba-api/contexts', 'javadaba-api/apps']) {
    let dirs = [];
    try { dirs = fs.list(root); } catch { continue; }
    for (const d of dirs) {
      const path = `${root}/${d}`;
      try { poms[path] = readModulePoms(fs, path); } catch (e) { poms[path] = []; problems.push(e.message); }
      add({ id: `api:${d}`, label: d, kind: 'service', group: 'api' }, path);
    }
  }
  const apiId = (path) => `api:${path.split('/').pop()}`;
  const byArtifact = Object.fromEntries(Object.entries(poms).flatMap(([path, list]) => list.filter((v) => v.artifactId).map((v) => [v.artifactId, apiId(path)])));
  for (const [path, list] of Object.entries(poms)) {
    for (const dep of list.flatMap((v) => v.deps)) if (byArtifact[dep] && byArtifact[dep] !== apiId(path)) edges.push({ from: apiId(path), to: byArtifact[dep] });
  }

  for (const file of composeFiles) {
    let services;
    try { services = readCompose(fs.read(file)).services; } catch (e) { problems.push(`compose file ${file} is unreadable: ${e.message}`); continue; }
    if (services.length === 0) problems.push(`compose file ${file} lists no services`);
    for (const s of services) {
      const id = `compose:${s.name}`;
      if (!meta[id]) add({ id, label: s.name, kind: kindOfImage(s.image), group: 'infra', description: s.image ?? undefined }, file);
      for (const dep of s.dependsOn) edges.push({ from: id, to: `compose:${dep}` });
    }
  }

  const known = new Set(nodes.map((n) => n.id));
  const seen = new Set();
  const kept = edges.filter((e) => known.has(e.from) && known.has(e.to) && !seen.has(`${e.from}>${e.to}`) && seen.add(`${e.from}>${e.to}`));
  for (const e of kept) { meta[e.from].fanOut += 1; meta[e.to].fanIn += 1; }

  const used = new Set(nodes.map((n) => n.group));
  const trees = treeHashes(git, sha, Object.values(meta).map((m) => m.path));
  for (const m of Object.values(meta)) m.tree = trees[m.path] ?? null;
  return limit({ groups: [...groups].filter(([id]) => used.has(id)).map(([id, label]) => ({ id, label })), nodes, edges: kept, meta, problems });
}

/** One `git ls-tree -d` call for every path: `{ path: treeHash }`. A failed call leaves the hashes null. */
function treeHashes(git, sha, paths) {
  if (!git || !sha) return {};
  try {
    const out = git(['ls-tree', '-d', sha, ...paths]);
    return Object.fromEntries(out.split('\n').filter(Boolean).map((l) => { const [left, path] = l.split('\t'); return [path, left.split(' ')[2]]; }));
  } catch { return {}; }
}

/** Over 1 MiB: drop descriptions, then the compose layer; record the trim instead of failing. */
function limit(graph) {
  const size = (g) => Buffer.byteLength(JSON.stringify(g));
  if (size(graph) <= MAX_BYTES) return { ...graph, trimmed: [] };
  let g = { ...graph, nodes: graph.nodes.map(({ description, ...n }) => n), trimmed: ['descriptions'] };
  if (size(g) <= MAX_BYTES) return g;
  const keep = new Set(g.nodes.filter((n) => !n.id.startsWith('compose:')).map((n) => n.id));
  g = { ...g, nodes: g.nodes.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)), trimmed: ['descriptions', 'compose'] };
  g.meta = Object.fromEntries(Object.entries(g.meta).filter(([id]) => keep.has(id)));
  return g;
}
