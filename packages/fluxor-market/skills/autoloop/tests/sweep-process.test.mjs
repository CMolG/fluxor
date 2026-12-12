// Which processes a sweep's cleanup may signal, from a ps listing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workloadGroups } from '../scripts/lib/sweep-process.mjs';

const OWNER = 900;
const LEADER = 1000;
const row = (pid, group, third, stat = 'S') => [String(pid), String(group), String(third), stat];

// What macOS's ps prints with ppid as the third column: its session column is 0 for every process.
const mac = [
  row(0, 0, 0, 'Ss'), // kernel_task
  row(1, 1, 0, 'Ss'), // launchd
  row(401, 401, 1, 'Ss'), // WindowServer
  row(500, 500, 1), // loginwindow
  row(600, 600, 1), // Terminal
  row(OWNER, OWNER, 600), // the lease owner
  row(LEADER, LEADER, OWNER), // the workload's leader, spawned detached
  row(1001, LEADER, LEADER), // its child, in its group
  row(1002, 1002, 1001), // an instrument that made its own group
  row(1003, 1002, 1002), // that instrument's child
  row(1004, 1004, 1001, 'Z'), // a zombie
  row(2000, 2000, 1), // an unrelated orphan
];

test('on macOS the workload is the leader\'s group and its descendants\' groups, nothing else', () => {
  assert.deepEqual([...workloadGroups(mac, { leader: LEADER, darwin: true, self: OWNER })].sort(), [LEADER, 1002]);
});

test('on macOS a leader that already exited leaves its group and that group\'s descendants', () => {
  const gone = mac.filter(([pid]) => Number(pid) !== LEADER);
  assert.deepEqual([...workloadGroups(gone, { leader: LEADER, darwin: true, self: OWNER })].sort(), [LEADER, 1002]);
});

test('on macOS a finished workload has no group left', () => {
  const finished = mac.filter(([pid]) => Number(pid) < 1000 || Number(pid) === 2000);
  assert.equal(workloadGroups(finished, { leader: LEADER, darwin: true, self: OWNER }).size, 0);
});

test('a listing that would reach the owner, or group 0 or 1, is refused instead of signaled', () => {
  const ownerInside = mac.map((r) => (Number(r[0]) === OWNER ? row(OWNER, LEADER, 600) : r));
  assert.throws(() => workloadGroups(ownerInside, { leader: LEADER, darwin: true, self: OWNER }), /cannot be told apart/);
  const launchdChild = [...mac, row(3000, 1, LEADER)];
  assert.throws(() => workloadGroups(launchdChild, { leader: LEADER, darwin: true, self: OWNER }), /cannot be told apart/);
  assert.throws(() => workloadGroups(mac, { leader: LEADER, darwin: true, self: 4242 }), /cannot be told apart/);
});

// What Linux's ps prints with sid as the third column: the leader's setsid made its own session.
const linux = [
  row(1, 1, 1, 'Ss'),
  row(600, 600, 600, 'Ss'),
  row(OWNER, OWNER, OWNER),
  row(LEADER, LEADER, LEADER, 'Ss'),
  row(1002, 1002, LEADER), // an instrument that made its own group in the session
  row(1005, 1005, LEADER, 'Z'),
  row(2000, 2000, 600), // another process of the person's session
];

test('on Linux the workload is the leader\'s session, whatever groups it made', () => {
  assert.deepEqual([...workloadGroups(linux, { leader: LEADER, darwin: false, self: OWNER })].sort(), [LEADER, 1002]);
});

test('on Linux an owner inside the workload\'s session is refused', () => {
  const shared = linux.map((r) => (Number(r[0]) === OWNER ? row(OWNER, OWNER, LEADER) : r));
  assert.throws(() => workloadGroups(shared, { leader: LEADER, darwin: false, self: OWNER }), /cannot be told apart/);
});
