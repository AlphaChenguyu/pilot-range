/**
 * Ammo danger-colour regression: the count turns red as a *fraction* of the
 * live weapon's magazine, never at a fixed round count.
 *
 * The bug this exists for: `ammo <= 6` painted a *full* Wingman (6/6) red,
 * because six is the whole magazine on that gun. A pilot who just drew a
 * loaded pistol was told they were empty.
 *
 * Headless browser only — never touches the user's mouse or keyboard.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const errors = [];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const ammo = root?.querySelector('[data-part="ammo"]');
    const max = root?.querySelector('[data-part="ammo-max"]');
    return {
      ammo: Number(ammo?.textContent?.trim() ?? 0),
      max: max?.textContent?.trim() ?? '',
      low: ammo?.classList.contains('low') ?? false,
      // What the pilot actually sees, not just a class name.
      color: ammo ? getComputedStyle(ammo).color : '',
    };
  });

const steps = [];
const record = async (label) => {
  const s = await read();
  steps.push({ label, ...s });
  return s;
};

// 1. C.A.R. starts loaded and must not be painted as danger.
const car = await record('car-loaded');

// 2. Empty the C.A.R. down to a quarter of its 30-round mag (<= 8 reads low).
for (let i = 0; i < 22; i += 1) {
  await page.mouse.down();
  await page.waitForTimeout(45);
  await page.mouse.up();
  await page.waitForTimeout(45);
}
await page.waitForTimeout(200);
const carLow = await record('car-low');

// 3. Swap to the Wingman: full magazine, must NOT be red (the regression).
await page.keyboard.press('Digit2');
await page.waitForTimeout(500);
const wingFull = await record('wingman-full');

// 4. Spend the magazine down to one round: 1/6 is under the quarter threshold,
//    so it must read as danger.
for (let i = 0; i < 12; i += 1) {
  const now = await read();
  if (now.ammo <= 1) break;
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(160);
}
await page.waitForTimeout(200);
const wingLow = await record('wingman-low');

/** The rule the HUD is supposed to follow: a quarter of this magazine, min 1. */
const lowExpected = (s) => {
  const size = Number((s.max.match(/\d+/) ?? ['0'])[0]) || s.ammo;
  return s.ammo <= Math.max(1, Math.ceil(size * 0.25));
};

const checks = {
  carLoadedNotLow: car.ammo > 6 && !car.low,
  carLowTurnsRed: carLow.low && lowExpected(carLow),
  wingmanFullNotLow: wingFull.ammo === 6 && !wingFull.low,
  wingmanFullColorDiffers: wingFull.color !== carLow.color,
  wingmanLowTurnsRed: wingLow.ammo <= 1 && wingLow.low,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
const report = { checks, pass, steps, errors };

await page.screenshot({ path: resolve(outDir, 'ammo-color.png') }).catch(() => {});
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(pass ? 0 : 1);
