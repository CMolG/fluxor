// Seeds the fixture project of a run on the LOCAL Officium through its MCP: the project, optional setup steps
// (roles, work profile), then the golden cards (backlog.importMarkdown). `api` is the local base URL, never production.
export async function mcp({ api, token, operation, params = {}, doFetch = fetch }) {
  const res = await doFetch(`${api}/officium/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query', arguments: { operation, params } } }),
  });
  if (!res.ok) throw new Error(`MCP transport ${res.status}: ${await res.text()}`);
  const { result, error } = await res.json();
  if (error || !result || result.isError) throw new Error(`MCP ${operation} failed: ${JSON.stringify(error ?? result)}`);
  return result.structuredContent;
}

/** `steps` are [operation, params] pairs run after the project exists; `{projectId}` in params is filled in. */
export async function seed({ api, token, name = 'Proving ground fixture', keyPrefix, markdown, steps = [], doFetch = fetch }) {
  const call = (operation, params) => mcp({ api, token, operation, params, doFetch });
  const project = await call('projects.create', { name, keyPrefix });
  const projectId = project.id ?? project.projectId;
  for (const [operation, params] of steps) await call(operation, { projectId, ...params });
  const imported = await call('backlog.importMarkdown', { projectId, markdown });
  return { projectId, keyPrefix, imported };
}

/** A random key prefix: dev login maps every email to one account, so a fixed prefix would collide across runs. */
export const randomPrefix = () => `PG${Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z]/g, 'X')}`;
