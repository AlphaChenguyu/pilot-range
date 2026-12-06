/**
 * Wheel weapon swap: the mouse wheel cycles the same slots as 1 / 2.
 *
 * Down (W3C positive deltaY, away from the user) is "next slot"; up is
 * "previous". Two slots today, so either direction lands on the other gun and a
 * second notch wraps back — that is the behaviour asserted here, because a
 * wheel that only ever moves one way reads as broken the moment a third slot
 * exists.
 *
 * Headless browser only — never touches the user's mouse or keyboard.
 */
import { createRequire } from 'node:module';
const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
// Pointer lock: the input realm only forwards wheel while the canvas owns it.
await page.mouse.click(640, 360);
await page.waitForTimeout(500);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const icon = root?.querySelector('[data-part="weapon-icon"]')?.getAttribute('src') ?? '';
    return {
      ammo: Number(get('ammo')) || 0,
      max: get('ammo-max'),
      label: get('ammo-status'),
      icon: icon.slice(-24),
    };
  });

const steps = [];
const record = async (label) => {
  const step = { label, ...(await read()) };
  steps.push(step);
  return step;
};

const start = await record('start');
await page.mouse.wheel(0, 120);
await page.waitForTimeout(450);
const down = await record('wheel-down');
await page.mouse.wheel(0, 120);
await page.waitForTimeout(450);
const downAgain = await record('wheel-down-again');
await page.mouse.wheel(0, -120);
await page.waitForTimeout(450);
const up = await record('wheel-up');

const checks = {
  startsOnCar: start.ammo === 30,
  wheelDownSwaps: down.ammo === 6 && down.max.includes('6'),
  wheelDownWrapsBack: downAgain.ammo === 30,
  wheelUpSwapsBack: up.ammo === 6,
  iconAndLabelFollow: down.label === 'WINGMAN' && down.icon !== start.icon,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(JSON.stringify({ checks, pass, steps, errors }, null, 2));
await browser.close();
process.exit(pass ? 0 : 1);
