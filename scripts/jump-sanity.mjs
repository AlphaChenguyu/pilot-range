/**
 * Minimal pointer-lock + jump sanity probe: click, confirm the HUD reports
 * lock, press Space once and read the movement state at high frequency.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.error('PAGEERROR:', e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1200);
await page.mouse.click(640, 360);
await page.waitForTimeout(600);

const locked = await page.evaluate(() => {
  const host = document.querySelector('#game-ui')?.querySelector('*');
  return host?.classList?.contains('locked') ?? false;
});
console.log('locked:', locked, 'pointerLockElement:', await page.evaluate(() => document.pointerLockElement !== null));

const samples = [];
await page.keyboard.down('Space');
for (let i = 0; i < 14; i += 1) {
  const s = await page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    return { state: get('state'), jumps: get('jumps'), y: (get('pos').match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? '?' };
  });
  samples.push(s);
  await page.waitForTimeout(90);
}
await page.keyboard.up('Space');
console.log(JSON.stringify(samples));
await browser.close();
