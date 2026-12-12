// The loop's comparative metrics: per run cell (model/effort) and construction mode (an epic's
// sweep or a card built alone), what a delivery costs, how fast it comes, and how it fares at its first review.
// Pure functions over `extract` records, so the test pins them on synthetic sessions.

const MODES = ['sweep', 'build'];
const DAY = 86_400_000;

/** Every section, for the sessions started in [from, to] (yyyy-mm-dd, inclusive; null = all). */
export function aggregate(records, { from = null, to = null } = {}) {
  const { ids, meta } = cardsOf(records);
  const key = (ref) => ids[ref] ?? ref;
  const sessions = records.map((r) => withKeys(r, key)).filter((s) => inPeriod(s.startedAt, from, to))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const first = sessions[0]?.startedAt.slice(0, 10) ?? null;
  const last = sessions.at(-1)?.startedAt.slice(0, 10) ?? null;
  const period = { from: from ?? first, to: to ?? last };
  period.days = period.from ? Math.round((Date.parse(period.to) - Date.parse(period.from)) / DAY) + 1 : 0;
  const built = builtBy(sessions);
  const decisions = decisionsOf(sessions);
  return {
    period: { ...period, sessions: sessions.length, usd: round(sum(sessions.map((s) => s.cost))) },
    kinds: kinds(sessions),
    construction: construction(sessions, built, decisions, period.days),
    quality: quality(built, decisions, meta),
    review: review(sessions),
    relaunches: relaunches(sessions),
  };
}

function cardsOf(records) {
  const ids = {};
  const meta = {};
  for (const r of records) {
    Object.assign(ids, r.cards.ids);
    Object.assign(meta, r.cards.meta);
  }
  return { ids, meta };
}

function withKeys(record, key) {
  const writes = Object.fromEntries(Object.entries(record.writes)
    .map(([kind, list]) => [kind, list.filter(([ref, at]) => ref && at).map(([ref, at]) => [key(ref), at])]));
  return { ...record.session, ...writes };
}

/** Each card's construction: the mode, cell and time of the first session that delivered it, and its build minutes. */
function builtBy(sessions) {
  const built = new Map();
  for (const s of sessions.filter((x) => MODES.includes(x.kind))) {
    let previous = Date.parse(s.startedAt);
    const seen = new Set();
    for (const [card, at] of [...s.checkpoints, ...s.toReview].sort((a, b) => a[1].localeCompare(b[1]))) {
      if (seen.has(card)) continue;
      seen.add(card);
      const time = Date.parse(at);
      if (!built.has(card)) {
        built.set(card, { mode: s.kind, cell: cellOf(s), at: time, buildMinutes: (time - previous) / 60_000 });
      }
      previous = time;
    }
  }
  return built;
}

/** Each card's review decisions in time order: `[{at, approved}]`. */
function decisionsOf(sessions) {
  const decisions = new Map();
  for (const s of sessions) {
    for (const [card, at] of s.approved) push(decisions, card, { at: Date.parse(at), approved: true });
    for (const [card, at] of s.sentBack) push(decisions, card, { at: Date.parse(at), approved: false });
  }
  for (const list of decisions.values()) list.sort((a, b) => a.at - b.at);
  return decisions;
}

function kinds(sessions) {
  const total = sum(sessions.map((s) => s.cost));
  const groups = groupBy(sessions, (s) => s.kind);
  return [...groups].map(([kind, list]) => ({
    kind,
    sessions: list.length,
    sessionShare: share(list.length, sessions.length),
    usd: round(sum(list.map((s) => s.cost))),
    usdShare: share(sum(list.map((s) => s.cost)), total),
    medianUsd: round(median(list.map((s) => s.cost))),
  })).sort((a, b) => b.usd - a.usd);
}

/** Cost and speed per (cell, mode): sessions, deliveries, $ per delivery, build minutes, waits to review. */
function construction(sessions, built, decisions, days) {
  const groups = groupBy(sessions.filter((s) => MODES.includes(s.kind)), (s) => `${cellOf(s)} ${s.kind}`);
  return [...groups].map(([group, list]) => {
    const [cell, mode] = group.split(' ');
    const deliveries = sum(list.map((s) => new Set([...s.checkpoints, ...s.toReview].map(([card]) => card)).size));
    const cards = [...built].filter(([, b]) => b.mode === mode && b.cell === cell);
    const slotHours = sum(list.map((s) => s.minutes)) / 60;
    const waits = (pick) => cards.map(([card, b]) => {
      const decision = (decisions.get(card) ?? []).find((d) => d.at >= b.at && pick(d));
      return decision ? (decision.at - b.at) / 3_600_000 : null;
    }).filter((x) => x !== null);
    return {
      cell,
      mode,
      sessions: list.length,
      deliveries,
      cards: cards.length,
      usdPerDelivery: deliveries ? round(sum(list.map((s) => s.cost)) / deliveries) : null,
      noDeliveryShare: share(list.filter((s) => !s.checkpoints.length && !s.toReview.length).length, list.length),
      earlyQuits: list.filter((s) => s.earlyQuit).length,
      cardsPerDay: days ? round(cards.length / days, 1) : null,
      cardsPerSlotHour: slotHours ? round(cards.length / slotHours) : null,
      buildMinutes: spread(cards.map(([, b]) => b.buildMinutes)),
      hoursToFirstDecision: spread(waits(() => true)),
      hoursToApproval: spread(waits((d) => d.approved)),
    };
  }).sort((a, b) => a.cell.localeCompare(b.cell) || a.mode.localeCompare(b.mode));
}

/** First-review approval per mode, overall and per category, for the cards built and decided in the period. */
function quality(built, decisions, meta) {
  const rows = [];
  for (const mode of MODES) {
    const reviewed = [...built].filter(([card, b]) => b.mode === mode && decisions.has(card));
    const row = (category, list) => ({
      mode,
      category,
      reviewed: list.length,
      firstApproved: list.filter(([card]) => decisions.get(card)[0].approved).length,
      sendBacksPerCard: list.length
        ? round(sum(list.map(([card]) => decisions.get(card).filter((d) => !d.approved).length)) / list.length)
        : null,
    });
    rows.push(row('all', reviewed));
    for (const [category, list] of groupBy(reviewed, ([card]) => meta[card]?.category ?? 'unknown')) {
      rows.push(row(category, list));
    }
  }
  return rows.map((r) => ({ ...r, firstApprovedShare: share(r.firstApproved, r.reviewed) }));
}

/** Review sessions: decisions, $ per decision, one-card vs multi-card. */
function review(sessions) {
  const list = sessions.filter((s) => s.kind === 'review').map((s) => ({
    s,
    decided: new Set([...s.approved, ...s.sentBack].map(([card]) => card)).size,
    sentBack: new Set(s.sentBack.map(([card]) => card)).size,
  }));
  const row = (scope, rows) => {
    const decided = sum(rows.map((r) => r.decided));
    return {
      scope,
      sessions: rows.length,
      decisions: decided,
      usdPerDecision: decided ? round(sum(rows.map((r) => r.s.cost)) / decided) : null,
      sendBackShare: share(sum(rows.map((r) => r.sentBack)), decided),
    };
  };
  return [
    row('all', list),
    row('one card', list.filter((r) => r.decided === 1)),
    row('several cards', list.filter((r) => r.decided > 1)),
    row('no decision', list.filter((r) => r.decided === 0)),
  ];
}

/** Relaunch sessions by the run they started on and the run they asked for. */
function relaunches(sessions) {
  const list = sessions.filter((s) => s.kind === 'relaunch');
  const groups = groupBy(list, (s) => {
    const to = s.relaunchTo ?? {};
    return `${cellOf(s)} -> ${to.model ?? '?'}/${to.effort ?? '?'}/${to.tier ?? '-'}`;
  });
  return [...groups].map(([route, rows]) => ({ route, sessions: rows.length, usd: round(sum(rows.map((s) => s.cost))) }))
    .sort((a, b) => b.sessions - a.sessions);
}

const cellOf = (s) => `${s.model}/${s.effort}`;
const inPeriod = (at, from, to) => (!from || at.slice(0, 10) >= from) && (!to || at.slice(0, 10) <= to);

function groupBy(list, by) {
  const groups = new Map();
  for (const item of list) push(groups, by(item), item);
  return groups;
}

function push(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function spread(values) {
  return values.length ? { n: values.length, median: round(median(values), 1), p90: round(quantile(values, 0.9), 1) } : { n: 0 };
}

const sum = (values) => values.reduce((t, v) => t + v, 0);
const share = (part, whole) => (whole ? round(part / whole, 3) : null);
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
