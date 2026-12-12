import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Node 18 and 20 lack import.meta.main. A linked installation must still run its CLI. */
export function isMainModule(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(meta.url));
  } catch {
    return false;
  }
}
