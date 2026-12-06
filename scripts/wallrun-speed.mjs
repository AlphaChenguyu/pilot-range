#!/usr/bin/env node
/**
 * Samples the HUD speed while running the long wall, to prove the wall run no
 * longer dumps speed on attach.
 *
 * Usage: node scripts/wallrun-speed.mjs [url]
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''), undefined, { timeout: 90000 });
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const g = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    return { speed: Number(g('speed')), state: g('state') };
  });

await page.mouse.click(640, 360);
await page.waitForTimeout(300);

// Strafe to the long wall at x = 10 (face at 9.6).
await page.keyboard.press('ShiftLeft'); // sprint is a toggle now
await page.keyboard.down('KeyD');
await page.waitForTimeout(1150);
await page.keyboard.up('KeyD');

const samples = [];
await page.keyboard.down('KeyW');
for (let i = 0; i < 4; i += 1) {
  await page.waitForTimeout(90);
  samples.push(await read());
}
await page.keyboard.press('Space');
for (let i = 0; i < 14; i += 1) {
  await page.waitForTimeout(90);
  samples.push(await read());
}
await page.keyboard.up('KeyW');
await page.screenshot({ path: resolve(import.meta.dirname, '../.forgeax/smoke/wallrun-speed.png') });

console.log(JSON.stringify(samples, null, 0));
await browser.close();
