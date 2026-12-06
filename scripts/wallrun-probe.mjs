#!/usr/bin/env node
/**
 * Player-level wall-run check along the long wall (x = 10, face at x = 9.6).
 * The pilot strafes up to the wall, then runs parallel to it (-Z) and jumps.
 * During a wall run the camera banks up to 0.15 rad, so the yellow stripe and
 * the wall edge tilt in the captures.
 *
 * Usage: node scripts/wallrun-probe.mjs [url]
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
await page.waitForTimeout(1200);
await page.mouse.click(640, 360);
await page.waitForTimeout(300);

// 1. Strafe right until the capsule touches the long wall.
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyD');
await page.waitForTimeout(1150);
await page.keyboard.up('KeyD');

// 2. Run parallel to the wall and leave the ground.
await page.keyboard.down('KeyW');
await page.waitForTimeout(260);
await page.keyboard.press('Space');
for (let i = 0; i < 5; i += 1) {
  await page.waitForTimeout(130);
  await page.screenshot({ path: resolve(outDir, `wallrun-${i}.png`) });
}

await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');
console.log('captured wallrun frames');
await browser.close();
