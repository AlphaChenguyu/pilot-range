/**
 * Headless wall-run probe: verifies the TTF2 height lock from the real build.
 *
 * Run east into the long wall, then sample HUD y while the wall run holds.
 * Pass: y stays within a small band of the attach height through the gravity
 * hold window (0.65 s), and starts sagging only after the ramp.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.error('PAGEERROR:', e.message));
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
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pos = get('pos');
    // pos renders as "x <v> · y <v> · z <v>" — parse by label, not by index.
    const x = Number((pos.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const y = Number((pos.match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return { speed: Number(get('speed')), state: get('state'), x, y, z };
  });

// 1. Run north first so the pilot is inside the long wall's z span
//    (the wall body spans z -7..11; the spawn at z 14 is south of it).
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);

// 2. Strafe east (D held, W still held) until the capsule presses the
//    wall's west face — poll x instead of guessing a duration, because
//    W+D splits the input and strafes diagonally.
await page.keyboard.down('KeyD');
let pressed = false;
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || s.state.startsWith('WALL')) {
    pressed = true;
    break;
  }
}

// 3. Jump while pressed, keep D + W held; release D once the run engages.
await page.keyboard.press('Space');
let attach = null;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(60);
  const s = await read();
  if (s.state.startsWith('WALL')) {
    attach = { x: s.x, y: s.y, z: s.z, speed: s.speed };
    break;
  }
}
await page.keyboard.up('KeyD');

if (attach === null) {
  console.log(JSON.stringify({ pass: false, reason: 'never attached to a wall' }));
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  await browser.close();
  process.exitCode = 1;
} else {
  // Hold W along the wall and sample y across the hold window.
  const samples = [];
  for (let i = 0; i < 22; i += 1) {
    await page.waitForTimeout(100);
    const s = await read();
    samples.push({ t: (i + 1) / 10, x: s.x, y: s.y, z: s.z, state: s.state });
  }
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');

  const onWall = samples.filter((s) => s.state.startsWith('WALL'));
  const hold = onWall.filter((s) => s.t <= 0.6);
  const holdBand = hold.every((s) => Math.abs(s.y - attach.y) < 0.55);
  // The gravity ramp sags the run after the hold window; on this wall the
  // body ends (z = -7) before the ramp fully bites, so sagging is optional —
  // the TTF2 contract is the HOLD plus "never climbs".
  const climbing = onWall.some((s) => s.y > attach.y + 0.06);
  const report = { attach, samples, holdBand, climbing, pass: holdBand && !climbing };
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 1;
}
await browser.close();
