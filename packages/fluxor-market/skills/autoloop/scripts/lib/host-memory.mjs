import { execFileSync } from 'node:child_process';
import { freemem } from 'node:os';

const GiB = 2 ** 30;

function readMacCounters() {
  return execFileSync('/usr/sbin/sysctl', [
    '-n', 'hw.pagesize', 'vm.page_free_count', 'vm.page_pageable_external_count', 'kern.memorystatus_vm_pressure_level',
  ], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] });
}

function macHeadroomGiB(output) {
  const fields = output.trim().split(/\s+/);
  if (fields.length !== 4 || !fields.every((field) => /^\d+$/.test(field))) return null;
  const [pageSize, freePages, filePages, pressure] = fields.map(Number);
  const bytes = (freePages + filePages) * pageSize;
  if (pageSize === 0 || !Number.isSafeInteger(bytes)) return null;
  // XNU exposes a dispatch mask (1 is normal). Under pressure, keep new work off this host.
  // The kernel's free and pageable external queues exclude wired and anonymous pages.
  return pressure === 1 ? bytes / GiB : 0;
}

export function availableMemoryGiB({ platform = process.platform, rawFree = freemem, readMac = readMacCounters } = {}) {
  if (platform === 'darwin') {
    try {
      const available = macHeadroomGiB(readMac());
      if (available !== null) return available;
    } catch {
      // Older kernels may lack a counter. The native free reading still enforces the configured floor.
    }
  }
  return rawFree() / GiB;
}
