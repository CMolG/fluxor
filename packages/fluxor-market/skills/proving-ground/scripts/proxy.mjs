// A recording CONNECT/HTTP proxy for the network check: it passes loopback through, refuses and records
// every other host, and the smoke fails when `forbidden()` is not empty.
import { createServer } from 'node:http';
import { connect } from 'node:net';

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

export function startProxy() {
  const seen = [];
  const server = createServer((req, res) => {
    const host = new URL(req.url, 'http://x').hostname;
    seen.push(host);
    res.writeHead(403).end('proving-ground: only loopback');
  });
  server.on('connect', (req, socket, head) => {
    const [host, port] = req.url.split(':');
    seen.push(host);
    if (!LOOPBACK.test(host)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = connect(Number(port), host, () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); up.write(head); up.pipe(socket); socket.pipe(up); });
    up.on('error', () => socket.destroy());
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    forbidden: () => seen.filter((h) => !LOOPBACK.test(h)),
    stop: () => server.close(),
  })));
}
