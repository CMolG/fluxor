/**
 * The loop's comparative metrics: four synthetic sessions (an epic's sweep that completes two
 * checkpoints, a card built alone, a review that decides all three, and a relaunch) become cost, speed and first-review
 * figures per run cell and construction mode. Synthetic transcripts: a real one is personal data that stays on its
 * machine.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { extract as extractWith } from "../scripts/lib/metrics/extract.mjs";
import { aggregate } from "../scripts/lib/metrics/aggregate.mjs";
import { render } from "../scripts/lib/metrics/render.mjs";
import * as officium from "../../backlog/scripts/officium-metrics.mjs";

const extract = (text, file) => extractWith(text, file, officium);

const PROJECT = "11111111-2222-4333-8444-555555555555";
const UUID_20 = "0407e967-169b-4244-98a8-f9cd8200f189";
let n = 0;

/** A session starting `start` minutes after 2026-11-14T10:00Z, as JSONL. */
function session(start, model, effort, steps, usd) {
  const at = (m) => new Date(Date.parse("2026-11-14T10:00:00Z") + (start + m) * 60_000).toISOString();
  const records = [{ type: "user", timestamp: at(0), message: { content:
    `## This session\n- This session runs model \`${model}\` with effort \`${effort}\` and tool tier \`write\`.` } }];
  for (const [m, step] of steps) {
    const id = `t${++n}`;
    if (step.bash) {
      records.push({ type: "assistant", timestamp: at(m), message: { content: [
        { type: "tool_use", id, name: "Bash", input: { command: step.bash } }] } });
      continue;
    }
    records.push({ type: "assistant", timestamp: at(m), message: { content: [
      { type: "tool_use", id, name: "mcp__officium__query", input: { operation: step.op, params: step.params } }] } });
    records.push({ type: "user", timestamp: at(m), message: { content: [
      { type: "tool_result", tool_use_id: id, content: JSON.stringify(step.result ?? { ok: true }) }] } });
  }
  records.push({ type: "cost-state", totalCostUSD: usd });
  return records.map((r) => JSON.stringify(r)).join("\n");
}

const body = (id, key, category, epic) =>
  ({ id, projectId: PROJECT, key, number: Number(key.split("-")[1]), title: `Card ${key}`, description: "x",
    status: "todo", category, order: 1, estimate: 0, epic });
const cli = (args) => ({ bash: `node .harness/skills/autoloop/scripts/autoloop.mjs ${args}` });

const SWEEP = session(0, "claude-sonnet-5-5", "medium", [
  [0.5, { op: "cards.next", params: {}, result: { key: "JAVA-10", sweep: { phase: "action", next: "JAVA-11" } } }],
  [1, cli("begin JAVA-10")],
  [2, { op: "cards.get", params: { keyOrId: "JAVA-11" }, result: body("11111111-1111-4111-8111-111111111111", "JAVA-11", "feature", "JAVA-10") }],
  [3, { op: "cards.get", params: { keyOrId: "JAVA-12" }, result: body("12121212-1212-4121-8121-121212121212", "JAVA-12", "bug", "JAVA-10") }],
  [10, { op: "cards.setCheckpoint", params: { cardId: "JAVA-11", state: "completed" } }],
  [30, { op: "cards.setCheckpoint", params: { cardId: "JAVA-12", state: "completed" } }],
  [31, cli("done")],
], 3);

const BUILD = session(5, "claude-sonnet-5-5", "medium", [
  [0.5, { op: "cards.get", params: { keyOrId: "JAVA-20" }, result: body(UUID_20, "JAVA-20", "bug", null) }],
  [1, cli("begin JAVA-20")],
  [6, { op: "cards.move", params: { key: "JAVA-20", status: "review" }, result: { error: "version_conflict", message: "stale" } }],
  [8, { op: "cards.move", params: { key: "JAVA-20", status: "review" } }],
  [9, cli("done")],
], 1);

const REVIEW = session(60, "claude-sonnet-5-5", "high", [
  [1, cli("integrate JAVA-10 merge")],
  [20, { op: "cards.move", params: { cardId: "JAVA-11", status: "deploy", role: "code-reviewer" } }],
  [25, { op: "cards.move", params: { cardId: "JAVA-12", status: "todo", reviewReturn: { reasons: ["regression"] } } }],
  [30, { op: "cards.move", params: { cardId: UUID_20, status: "deploy", role: "code-reviewer" } }],
  [31, cli("done")],
], 2);

const RELAUNCH = session(120, "claude-sonnet-5-5", "medium", [
  [1, cli("relaunch --model claude-opus-5-5 --effort high --tier comment")],
], 0.4);

const records = [SWEEP, BUILD, REVIEW, RELAUNCH].map((text, i) => extract(text, `/x/wt-loop-${i + 1}/s${i}.jsonl`));
const report = aggregate(records);
const row = (cell, mode) => report.construction.find((r) => r.cell === cell && r.mode === mode);

test("a successful write is classified; a failed one never counts", () => {
  const delivery = (op, params) => officium.classify(op, params).delivery;
  assert.deepEqual(delivery("cards.move", { key: "A-1", status: "review" }), { kind: "toReview", ref: "A-1" });
  assert.deepEqual(delivery("cards.move", { key: "A-1", status: "todo", reviewReturn: {} }), { kind: "sentBack", ref: "A-1" });
  assert.equal(delivery("cards.move", { key: "A-1", status: "doing" }), null);
  assert.deepEqual(records[1].writes.toReview.map(([ref]) => ref), ["JAVA-20"], "the version_conflict move is not a delivery");
});

test("sessions and spend by kind", () => {
  const kinds = Object.fromEntries(report.kinds.map((k) => [k.kind, k.sessions]));
  assert.deepEqual(kinds, { sweep: 1, build: 1, review: 1, relaunch: 1 });
  assert.equal(report.period.usd, 6.4);
});

test("construction per cell and mode: deliveries, $ per delivery, build minutes", () => {
  const sweep = row("claude-sonnet-5-5/medium", "sweep");
  assert.equal(sweep.deliveries, 2);
  assert.equal(sweep.usdPerDelivery, 1.5);
  assert.deepEqual(sweep.buildMinutes, { n: 2, median: 15, p90: 20 }, "10 min to the first checkpoint, 20 to the second");
  const build = row("claude-sonnet-5-5/medium", "build");
  assert.equal(build.usdPerDelivery, 1);
  assert.deepEqual(build.buildMinutes, { n: 1, median: 8, p90: 8 });
});

test("delivery speed: hours from delivery to the first decision and to approval, a UUID resolved to its key", () => {
  const sweep = row("claude-sonnet-5-5/medium", "sweep");
  assert.equal(sweep.hoursToApproval.n, 1, "JAVA-12 was sent back, never approved");
  assert.equal(sweep.hoursToApproval.median, 1.2, "JAVA-11: done at 10:10, approved at 11:20");
  const build = row("claude-sonnet-5-5/medium", "build");
  assert.equal(build.hoursToApproval.median, 1.3, "JAVA-20 by its UUID: in review at 10:13, approved at 11:30");
});

test("first-review approval per mode and category", () => {
  const q = (mode, category) => report.quality.find((r) => r.mode === mode && r.category === category);
  assert.deepEqual([q("sweep", "all").reviewed, q("sweep", "all").firstApproved, q("sweep", "all").sendBacksPerCard], [2, 1, 0.5]);
  assert.equal(q("sweep", "feature").firstApproved, 1);
  assert.equal(q("sweep", "bug").firstApproved, 0);
  assert.equal(q("build", "bug").firstApprovedShare, 1);
});

test("review sessions and relaunch routes", () => {
  const several = report.review.find((r) => r.scope === "several cards");
  assert.deepEqual([several.sessions, several.decisions, several.usdPerDecision, several.sendBackShare], [1, 3, 0.67, 0.333]);
  assert.deepEqual(report.relaunches, [{ route: "claude-sonnet-5-5/medium -> claude-opus-5-5/high/comment", sessions: 1, usd: 0.4 }]);
});

test("a period filter keeps only the sessions started in it, and the text report names every section", () => {
  assert.equal(aggregate(records, { from: "2026-11-15" }).period.sessions, 0);
  const text = render(report);
  for (const title of ["Sessions and spend by kind", "Construction per cell and mode", "Delivery speed", "First-review approval", "Review sessions", "Relaunches"]) {
    assert.match(text, new RegExp(title));
  }
});
