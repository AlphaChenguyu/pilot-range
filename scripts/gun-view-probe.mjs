/**
 * Visual check for the first-person weapon: whatever mesh the scene ships, this
 * captures the resting view plus a crop of the weapon so scale/orientation and
 * the albedo can be eyeballed without opening the game.
 *
 * Headless only; never touches the user's mouse or keyboard.
 */
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = process.argv[3] ?? '.forgeax/smoke';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(700);

await mkdir(outDir, { recursive: true });
await page.screenshot({ path: resolve(outDir, 'gun-car.png') });
// Weapon occupies the lower-right; crop tight so the model fills the frame.
await page.screenshot({
  path: resolve(outDir, 'gun-car-close.png'),
  clip: { x: 640, y: 300, width: 640, height: 420 },
});
// One shot, to prove the muzzle flash still sits at the barrel. The flash lives
// for 60 ms, so the capture has to happen inside that window.
await page.mouse.down();
await page.waitForTimeout(30);
await page.screenshot({ path: resolve(outDir, 'gun-car-fire.png') });
await page.mouse.up();

console.log(JSON.stringify({ errors, out: outDir }));
await browser.close();
