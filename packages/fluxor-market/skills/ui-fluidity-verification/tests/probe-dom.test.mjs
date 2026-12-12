// probe.js against a real layout engine (Chromium): the wiring the pure helpers cannot reach (JAVA-2166).
// Needs playwright-core and a Chromium; skipped where the checkout has neither (no install in the market).
// Run from packages/fluxor-market: node --test skills/ui-fluidity-verification/tests/probe-dom.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const PROBE = new URL('../assets/probe.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let chromium = null;
try {
  ({ chromium } = createRequire(new URL('../../../../apps/album/package.json', import.meta.url))('@playwright/test'));
} catch { chromium = null; }
let browser = null;
if (chromium) { try { browser = await chromium.launch(); } catch { browser = null; } }
const skip = browser ? false : 'no playwright Chromium in this checkout';
after(async () => { if (browser) await browser.close(); });

async function findings(html, rule) {
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  await page.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0}</style>${html}`);
  await page.addScriptTag({ path: PROBE });
  const a = await page.evaluate(() => globalThis.__fluidity.audit());
  await page.close();
  return a.findings.filter((f) => f.rule === rule);
}

const chips = '<div style="width:600px;height:1px"></div><nav style="overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:360px">First chip</span><span style="display:inline-block;width:300px">Last chip</span></nav>';

test('clipped-text: a scroller row inside a clipping main is not reported', { skip }, async () => {
  assert.equal((await findings(`<main style="overflow-x:clip;width:390px">${chips}</main>`, 'clipped-text')).length, 0);
});

test('clipped-text: the same text directly in the clipper is still reported', { skip }, async () => {
  const html = '<main style="overflow-x:clip;width:390px;white-space:nowrap"><span style="display:inline-block;width:360px">First</span><span style="display:inline-block;width:300px">Cut text</span></main>';
  assert.equal((await findings(html, 'clipped-text')).length, 1);
});

test('clipped-text: a fixed box inside the clipper is skipped, one held by a transformed wrapper is reported', { skip }, async () => {
  const fixed = (wrap) => `<main style="overflow-x:clip;width:390px;height:100px;position:relative">${wrap('<div style="position:fixed;left:0;top:0;white-space:nowrap;width:600px;padding-left:380px">Fixed label that runs past the clipper</div>')}</main>`;
  assert.equal((await findings(fixed((x) => `<div>${x}</div>`), 'clipped-text')).length, 0);
  assert.equal((await findings(fixed((x) => `<div style="transform:translateX(0)">${x}</div>`), 'clipped-text')).length, 1);
});

const under = (cards) => `<button style="position:absolute;left:100px;top:300px;width:120px;height:44px">Accept</button>${cards}`;
const blocker = '<div style="position:fixed;inset:0;z-index:20"></div>';
const card = '<div style="position:fixed;left:20px;right:20px;top:260px;height:140px;z-index:21;background:#fff"></div>';
const bar = '<div style="position:fixed;left:0;right:0;top:280px;height:100px;z-index:21;background:#fff"></div>';

test('occluded-target: a card stacked over a full-viewport blocker makes the control inert', { skip }, async () => {
  assert.equal((await findings(under(blocker + card), 'occluded-target')).length, 0);
});

test('occluded-target: a small non-modal fixed bar over the control is still reported', { skip }, async () => {
  assert.equal((await findings(under(bar), 'occluded-target')).length, 1);
});
