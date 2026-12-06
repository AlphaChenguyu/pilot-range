#!/usr/bin/env node
/**
 * Zoomed capture around the crosshair while firing, to inspect the impact marker.
 * Usage: node scripts/zoom-fire.mjs [url]
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve(import.meta.dirname, '../.forgeax/smoke');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''), undefined, { timeout: 90000 });
await page.waitForTimeout(1500);

await page.mouse.click(640, 360);
await page.waitForTimeout(400);

// Walk to the north wall so the hit point is close and easy to inspect.
await page.keyboard.down('KeyW');
await page.waitForTimeout(2200);
await page.keyboard.up('KeyW');
await page.waitForTimeout(400);

await page.mouse.down();
await page.waitForTimeout(100);
await page.screenshot({
  path: resolve(outDir, 'zoom-fire.png'),
  clip: { x: 440, y: 210, width: 400, height: 260 },
});
await page.waitForTimeout(60);
await page.screenshot({
  path: resolve(outDir, 'zoom-impact.png'),
  clip: { x: 440, y: 210, width: 400, height: 260 },
});
await page.mouse.up();
console.log('ok');
await browser.close();
