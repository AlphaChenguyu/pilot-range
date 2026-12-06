/**
 * Wingman recoil *feel* regression, measured through the HUD readout.
 *
 * The complaint this pins down: the pistol's view snapped up in a single
 * frame and dropped back inside ~180 ms, which reads as a twitch rather than a
 * kick. Two things had to change and both are checkable from the outside:
 *
 *   1. the rise is EASED - the camera-visible climb (`view=`) lags the logical
 *      kick (`up=`), so the sample taken mid-rise is a fraction of the peak
 *      instead of the whole thing;
 *   2. the up-and-down takes longer - the raised view is held ~200 ms and then
 *      eased back down, so the whole gesture is ~350-450 ms instead of ~180.
 *
 * The logical kick is unchanged and still 1.7 deg, so "smoother" must not mean
 * "weaker": the peak assertion guards that.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const errors = [];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const match = get('recoil').match(/up=(-?[\d.]+).*view=(-?[\d.]+)/);
    return {
      up: match ? Number(match[1]) : null,
      view: match ? Number(match[2]) : null,
      weapon: get('ammo-status'),
      ammo: Number(get('ammo')) || 0,
    };
  });

// ---- the pistol, drawn and ready ----------------------------------------
await page.keyboard.press('Digit2');
await page.waitForTimeout(500);
const armed = await read();

const rest = await read();

// ---- one shot, then sample the gesture at the HUD's own tick rate -------
await page.mouse.down();
await page.waitForTimeout(50);
await page.mouse.up();

const started = Date.now();
const track = [];
let lastView = -1;
for (let i = 0; i < 40; i += 1) {
  const sample = await read();
  const t = Date.now() - started;
  // Only keep a sample when the HUD actually ticked: polling faster than the
  // 12 Hz stream just repeats the previous text.
  if (sample.view !== lastView) {
    lastView = sample.view;
    track.push({ t, up: sample.up, view: sample.view });
  }
  if (sample.view === 0 && track.length > 2) break;
  await page.waitForTimeout(25);
}

const peakView = Math.max(...track.map((s) => s.view ?? 0));
const peakUp = Math.max(...track.map((s) => s.up ?? 0));
const zeroAt = track.find((s) => s.view === 0 && s.t > 30)?.t ?? -1;
const midRise = track.find((s) => (s.view ?? 0) > 0.05 && (s.view ?? 0) < peakView * 0.85);

const checks = {
  startsOnWingman: armed.weapon === 'WINGMAN',
  restedBeforeShot: rest.view === 0 && rest.up === 0,
  // Still a real kick: easing must not have flattened the shot.
  keepsTheKick: peakUp >= 1.55 && peakUp <= 1.9 && peakView >= 1.5 && peakView <= 1.9,
  // The proof that the rise is eased: the camera is caught *between* rest and
  // the top. The old one-frame snap could never produce this sample.
  sawEasedRise: midRise !== undefined,
  // And the whole gesture is no longer a twitch.
  holdsLongEnough: zeroAt > 250 && zeroAt < 800,
  // On the way up the camera must never run ahead of the logic (it is a
  // low-pass, not a spring). Checked only during the rise: once recovery
  // starts the logical value drops first, so the view legitimately sits above
  // it for a few ticks.
  viewTrailsTheLogic: track.filter((s) => s.t < 180).every((s) => (s.view ?? 0) <= (s.up ?? 0) + 0.02),
  noPageErrors: errors.length === 0,
};

const report = {
  pageErrors: errors,
  armed,
  rest,
  track,
  peakUp,
  peakView,
  zeroAt,
  midRise: midRise ?? null,
  checks,
  pass: Object.values(checks).every(Boolean),
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'wingman-recoil-feel.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(report.pass ? 0 : 1);
