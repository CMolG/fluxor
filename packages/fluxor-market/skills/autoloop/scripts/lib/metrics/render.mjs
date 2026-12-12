// The text form of the metrics report: one table per section.
export function render(report) {
  const out = [];
  const p = report.period;
  out.push(`Loop metrics ${p.from}..${p.to} (${p.days} days): ${p.sessions} sessions, $${p.usd} at list prices`);
  out.push('', 'Sessions and spend by kind', table(report.kinds, [
    ['kind', 'kind'], ['sessions', 'sessions'], ['% sessions', (r) => pct(r.sessionShare)], ['usd', 'usd'],
    ['% spend', (r) => pct(r.usdShare)], ['median usd', 'medianUsd']]));
  out.push('', 'Construction per cell and mode (compare within a cell)', table(report.construction, [
    ['cell', 'cell'], ['mode', 'mode'], ['sessions', 'sessions'], ['deliveries', 'deliveries'], ['cards', 'cards'],
    ['usd/delivery', 'usdPerDelivery'], ['no delivery', (r) => pct(r.noDeliveryShare)], ['early quits', 'earlyQuits']]));
  out.push('', 'Delivery speed per cell and mode (median / p90, n)', table(report.construction, [
    ['cell', 'cell'], ['mode', 'mode'], ['cards/day', 'cardsPerDay'], ['cards/slot-hour', 'cardsPerSlotHour'],
    ['build min/card', (r) => dist(r.buildMinutes)], ['h to 1st decision', (r) => dist(r.hoursToFirstDecision)],
    ['h to approval', (r) => dist(r.hoursToApproval)]]));
  out.push('', 'First-review approval per mode and category', table(report.quality, [
    ['mode', 'mode'], ['category', 'category'], ['reviewed', 'reviewed'], ['approved 1st', 'firstApproved'],
    ['%', (r) => pct(r.firstApprovedShare)], ['send-backs/card', 'sendBacksPerCard']]));
  out.push('', 'Review sessions', table(report.review, [
    ['scope', 'scope'], ['sessions', 'sessions'], ['decisions', 'decisions'], ['usd/decision', 'usdPerDecision'],
    ['send-back %', (r) => pct(r.sendBackShare)]]));
  out.push('', 'Relaunches: started on -> asked for (model/effort/tier)', table(report.relaunches, [
    ['route', 'route'], ['sessions', 'sessions'], ['usd', 'usd']]));
  return out.join('\n');
}

function table(rows, columns) {
  const cells = rows.map((row) => columns.map(([, get]) => String((typeof get === 'function' ? get(row) : row[get]) ?? '-')));
  const widths = columns.map(([title], i) => Math.max(title.length, ...cells.map((c) => c[i].length)));
  const line = (values) => values.map((v, i) => v.padEnd(widths[i])).join('  ').trimEnd();
  return [line(columns.map(([title]) => title)), ...cells.map(line)].join('\n');
}

const pct = (share) => (share === null || share === undefined ? '-' : `${Math.round(share * 100)}%`);
const dist = (d) => (d.n ? `${d.median} / ${d.p90} (${d.n})` : '-');
