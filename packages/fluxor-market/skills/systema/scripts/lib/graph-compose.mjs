// Services, databases and queues from docker-compose files: an indentation reading of the YAML subset
// (services, image, depends_on as list or map). An unreadable file is a problem, never a crash.
const KINDS = [
  [/postgres|clickhouse|redis|valkey|mysql|mongo/, 'database'],
  [/rabbitmq|kafka|nats/, 'queue'],
  [/nginx|traefik|caddy/, 'server'],
];
export const kindOfImage = (image) => KINDS.find(([re]) => re.test(image ?? ''))?.[1] ?? 'service';

/** `{ services: [{ name, image, dependsOn }] }` from a compose file's text. */
export function readCompose(text) {
  const services = [];
  let inServices = false;
  let current = null;
  let inDeps = false;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) { inServices = body === 'services:'; current = null; continue; }
    if (!inServices) continue;
    if (indent <= 2 && body.endsWith(':')) { current = { name: body.slice(0, -1), image: null, dependsOn: [] }; services.push(current); inDeps = false; continue; }
    if (!current) continue;
    if (/^image:/.test(body)) { current.image = body.slice(6).trim().replace(/^["']|["']$/g, ''); inDeps = false; continue; }
    if (/^depends_on:/.test(body)) {
      inDeps = true;
      const inline = body.slice(11).trim().match(/^\[(.*)\]$/);
      if (inline) { current.dependsOn.push(...inline[1].split(',').map((s) => s.trim()).filter(Boolean)); inDeps = false; }
      continue;
    }
    if (inDeps && body.startsWith('- ')) { current.dependsOn.push(body.slice(2).trim()); continue; }
    if (inDeps && indent <= 6 && body.endsWith(':') && !/^(condition|restart):/.test(body)) { current.dependsOn.push(body.slice(0, -1)); continue; }
    if (indent <= 4) inDeps = false;
  }
  return { services };
}
