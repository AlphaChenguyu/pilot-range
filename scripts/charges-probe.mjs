/**
 * Charge-bar + simultaneous-throw probe.
 *
 * Two things at once: the frag count must drain from the TOP segment down, and
 * a frag already in the air must not block the next throw — two can be live at
 * the same time, so a 300 ms gap is enough to spend both.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const outDir = resolve('.forgeax/smoke');
const errors = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const bars = [...(root?.querySelectorAll('[data-part="ab-frag-charges"] i') ?? [])];
    return {
      frags: Number(get('ab-frag-val')) || 0,
      // 100 = carried charge, 0 = spent, anything between = regenerating.
      fills: bars.map((b) => Number(b.dataset.fill ?? 0)),
    };
  });

const throwFrag = async () => {
  await page.keyboard.down('KeyG');
  await page.waitForTimeout(120);
  await page.keyboard.up('KeyG');
};

const two = await read();
await throwFrag();
await page.waitForTimeout(600);
const one = await read();
await page.screenshot({ path: resolve(outDir, 'charges-one-left.png') });

// Second throw while the first is still in the air (fuse is 1.9 s).
await throwFrag();
await page.waitForTimeout(250);
const bothLive = await read();
const midFlight = await page.screenshot({ path: resolve(outDir, 'frags-two-live.png') });

// Both fuses expire, then the regeneration clock starts. One grenade comes
// back per 8 s; the bottom segment is the one that returns first.
await page.waitForTimeout(2600);
const settled = await read();
await page.waitForTimeout(1200);
const charging = await read();
await page.screenshot({ path: resolve(outDir, 'frag-charging.png'), clip: { x: 0, y: 520, width: 470, height: 200 } });
// ~4 s in, then the 8 s mark.
await page.waitForTimeout(4400);
const oneBack = await read();
await page.screenshot({ path: resolve(outDir, 'frag-one-back.png') });
await page.waitForTimeout(8600);
const fullAgain = await read();

const checks = {
  startsFull: two.frags === 2 && two.fills.join() === '100,100',
  // Top segment (index 0) spent first: the bottom stays full, the top is on
  // the regen clock (a few percent by the time this reads, never 100).
  topSpentFirst: one.frags === 1 && one.fills[1] === 100 && one.fills[0] < 100,
  // The second throw worked 600 ms after the first: no one-grenade gate.
  // The top stays empty; the bottom starts charging immediately.
  secondThrowImmediate: bothLive.frags === 0 && bothLive.fills[0] === 0,
  staysEmptyAfterDetonations: settled.frags === 0,
  // The regenerating segment fills from 0 toward 100 rather than popping back.
  regenFillsGradually: settled.fills[1] > bothLive.fills[1] && charging.fills[1] < 100,
  regenReturnsOneGrenade: oneBack.frags === 1 && oneBack.fills[1] === 100,
  regenCapsAtCarried: fullAgain.frags === 2 && fullAgain.fills.join() === '100,100',
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    { two, one, bothLive, settled, charging, oneBack, fullAgain, checks, pass, midFlightBytes: midFlight?.length ?? 0 },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
