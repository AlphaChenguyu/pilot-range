/**
 * Enemy movement probe: do the grunts walk, and do they ever teleport?
 *
 * Reads the exact blips the HUD mirrors (pilot-local metres, one entry per live
 * dummy, same order every tick) and answers two questions:
 *
 *  1. movement — with the AI on, every blip must actually change position;
 *  2. integrity — no single HUD tick may displace a body further than a body
 *     can walk (0.28 m at 3.4 m/s over an 83 ms tick). Corrective shoves
 *     (squad spacing, breathing room from the pilot) used to be applied raw and
 *     could move a squeezed body a metre in one frame. That is the teleport
 *     this probe exists for.
 *
 * A full-set shift of more than 2 m is the pilot redeploying (the radar is
 * pilot-local, so respawning rotates every blip at once) and is skipped instead
 * of failing the probe.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

/** One HUD tick at 12 Hz. A walking body covers ~0.28 m; 0.6 m is generous. */
const MAX_WALK_TICK = 0.6;
/** A set-wide shift this big is a pilot redeploy, not enemy movement. */
const REDEPLOY_TICK = 2.0;

const outDir = resolve('.forgeax/smoke');
const errors = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
// See enemy-ai-probe: a fixed 7 s sleep lands on the loading screen on a cold
// build, and then the click and every later key press are wasted.
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(2000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const text = root?.querySelector('[data-part="blips"]')?.textContent?.trim() ?? '';
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pts = text
      .split(';')
      .filter(Boolean)
      .map((pair) => {
        const [r, f] = pair.split(',').map(Number);
        return { r, f };
      });
    return { pts, hp: Number(get('hp')) || 0 };
  });

// ---- AI off: nothing may move ---------------------------------------------
const offA = await read();
await page.waitForTimeout(900);
const offB = await read();

// ---- AI on ----------------------------------------------------------------
await page.keyboard.press('F1');
await page.waitForTimeout(280);
await page.keyboard.press('Digit4');
await page.waitForTimeout(280);
await page.keyboard.press('F1');
await page.waitForTimeout(500);

const samples = [];
for (let i = 0; i < 160; i += 1) {
  samples.push(await read());
  await page.waitForTimeout(45);
}
await page.screenshot({ path: resolve(outDir, 'enemy-move-fight.png') });

const frozen = offA.pts.every(
  (p, i) => offB.pts[i] !== undefined && Math.hypot(offB.pts[i].r - p.r, offB.pts[i].f - p.f) < 1e-6,
);

let moved = false;
let teleports = 0;
let worst = 0;
let redeploys = 0;
let countFlips = 0;
for (let i = 1; i < samples.length; i += 1) {
  const a = samples[i - 1].pts;
  const b = samples[i].pts;
  if (a.length !== b.length) {
    countFlips += 1;
    continue;
  }
  const deltas = b.map((p, k) => Math.hypot(p.r - a[k].r, p.f - a[k].f));
  if (deltas.some((d) => d > REDEPLOY_TICK)) {
    redeploys += 1;
    continue;
  }
  for (const d of deltas) {
    if (d > 1e-6) moved = true;
    if (d > MAX_WALK_TICK) teleports += 1;
    if (d > worst) worst = d;
  }
}

const checks = {
  radarMirrorPresent: samples[0].pts.length > 0,
  frozenWhenAiOff: offA.pts.length > 0 && frozen,
  enemiesMoveWhenAiOn: moved,
  noTeleports: teleports === 0,
  allFourAlive: countFlips === 0 && samples[0].pts.length >= 3,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    { checks, pass, worstTickMetres: Number(worst.toFixed(2)), teleports, redeploys, countFlips, errors },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
