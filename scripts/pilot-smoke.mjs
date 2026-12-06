#!/usr/bin/env node
/**
 * Browser smoke for the Pilot Range preview.
 *
 * Verifies a real frame loop (FPS readout advancing), no fatal panel, pointer
 * lock acquisition, and captures screenshots before/after a movement burst.
 *
 * Usage: node scripts/pilot-smoke.mjs http://localhost:5173/
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
// Playwright ships as an Engine dependency; reuse that exact install.
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve(import.meta.dirname, '../.forgeax/smoke');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({
  // Use the system Edge install: no browser download, real GPU stack.
  channel: 'msedge',
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan,UseSkiaRenderer',
    '--use-angle=default',
    '--ignore-gpu-blocklist',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = [];
page.on('console', (message) => logs.push(`[${message.type()}] ${message.text()}`));
page.on('pageerror', (error) => logs.push(`[pageerror] ${error.message}`));

const report = { url, fps: null, fatal: null, locked: false, screenshots: [], logs };

try {
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });

  // Wait for the host FPS readout to show a real number: frame-loop evidence.
  await page
    .waitForFunction(
      () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
      undefined,
      { timeout: 90000 },
    )
    .catch(() => {});
  await page.waitForTimeout(2500);

  report.fps = (await page.textContent('#forgeax-fps').catch(() => '')) ?? '';
  // The fatal panel is always in the DOM; only its diagnostics <pre> carries a real failure.
  const fatalDetails = ((await page.textContent('#forgeax-fatal-details').catch(() => '')) ?? '').trim();
  report.fatal = fatalDetails.length > 0 ? fatalDetails.slice(0, 800) : null;

  const shot = async (name) => {
    const path = resolve(outDir, `${name}.png`);
    await page.screenshot({ path });
    report.screenshots.push(path);
  };
  await shot('01-spawn');

  // Trusted click acquires pointer lock (Host-mediated); the click itself must not fire.
  await page.mouse.click(640, 360);
  await page.waitForTimeout(400);
  report.locked = await page.evaluate(() => document.pointerLockElement !== null);

  // Sprint forward, jump, then slide — the core traversal loop.
  await page.keyboard.down('KeyW');
  await page.keyboard.down('ShiftLeft');
  await page.waitForTimeout(900);
  await page.keyboard.press('Space');
  await page.waitForTimeout(220);
  await page.keyboard.press('Space');
  await page.waitForTimeout(600);
  await shot('02-airborne');
  await page.keyboard.down('ControlLeft');
  await page.waitForTimeout(500);
  await shot('03-slide');
  await page.keyboard.up('ControlLeft');
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.up('KeyW');

  // Weapon: fire a burst while locked. Muzzle flash lives 60ms, so capture mid-burst.
  await page.mouse.down();
  await page.waitForTimeout(120);
  await shot('04-fire');
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(40);
  await shot('05-impact');

  report.fpsAfter = (await page.textContent('#forgeax-fps').catch(() => '')) ?? '';
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  await writeFile(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
}

console.log(JSON.stringify({ ...report, logs: report.logs.slice(-25) }, null, 2));
