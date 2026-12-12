// `autoloop.mjs heavy run -- <cmd>`: the holder's side of the heavy-run lease. It takes the
// lease, waits for the supervisor's grant (every other slot down), runs the command renewing the lease,
// and releases on exit, SIGINT, SIGTERM or a crash.
import { spawn } from 'node:child_process';
import { acquire, expire, heavyConfig, leaseStale, newLease, readGrant, readLease, release, renew } from './heavy-run.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `command` holding the lease. `supervisorAlive()` says whether a supervisor will answer a request;
 * with none, the grant is immediate. Resolves to the command's exit code.
 */
export async function heavyRun({ dir, cfg, slot, card, command, supervisorAlive, log = console.error }) {
  const h = heavyConfig(cfg);
  const poll = (cfg.pollSeconds ?? 15) * 1000;
  let said = false;
  for (;;) {
    const now = Date.now();
    const lease = newLease({ slot, card, command: command.join(' '), ttlSeconds: h.ttlSeconds }, now);
    if (acquire(dir, lease)) return hold(dir, lease, cfg, h, command, supervisorAlive, log);
    const held = readLease(dir);
    if (leaseStale(dir, now)) {
      expire(dir, now); // a dead holder's lease: gone within its TTL
      continue;
    }
    if (!said) log(`heavy run: slot ${held?.slot ?? "-"} (${held?.command ?? "starting"}) holds the machine; waiting for it...`);
    said = true;
    await sleep(Math.min(poll, 5000));
  }
}

async function hold(dir, lease, cfg, h, command, supervisorAlive, log) {
  const done = () => release(dir, lease);
  process.on('exit', done);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
  const bound = (h.grantWaitSeconds ?? h.safePointSeconds + 2 * (cfg.pollSeconds ?? 15)) * 1000;
  const waitFrom = Date.now();
  while (readGrant(dir)?.leaseId !== lease.id && supervisorAlive()) {
    if (Date.now() - waitFrom > bound) {
      log('heavy run: ungranted, the other slots did not all stop in time; starting anyway');
      break;
    }
    renew(dir, lease, Date.now());
    await sleep(1000);
  }
  const timer = setInterval(() => {
    if (!renew(dir, lease, Date.now())) {
      log('heavy run: the lease was expired by the supervisor; the run goes on, ungranted');
      clearInterval(timer);
    }
  }, (h.ttlSeconds * 1000) / 4);
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit' });
  return new Promise((resolve) => {
    child.on('error', (e) => {
      clearInterval(timer);
      log(`heavy run: ${e.message}`);
      resolve(127);
    });
    child.on('close', (code) => {
      clearInterval(timer);
      done();
      resolve(code ?? 1);
    });
  });
}
