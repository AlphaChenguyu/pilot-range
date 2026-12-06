#!/usr/bin/env node
/**
 * HUD + fullscreen + input probe. Reads the DOM HUD (speed/state/ammo) to prove
 * the worker->presentation state stream and the weapon actually run, then tests
 * the fullscreen button.
 *
 * Usage: node scripts/hud-probe.mjs [url]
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

const readHud = () =>
  page.evaluate(() => {
    const host = document.querySelector('#game-ui')?.querySelector('*');
    const root = host?.shadowRoot ?? null;
    const pick = (part) => root?.querySelector(`[data-part="${part}"]`)?.textContent?.trim() ?? null;
    return {
      speed: pick('speed'),
      state: pick('state'),
      ammo: pick('ammo'),
      ammoStatus: pick('ammo-status'),
      hasShadow: root !== null,
      locked: document.pointerLockElement !== null,
    };
  });

const report = { idle: await readHud() };

await page.mouse.click(640, 360);
await page.waitForTimeout(300);
report.afterLock = await readHud();

await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(900);
report.running = await readHud();
await page.screenshot({ path: resolve(outDir, 'hud-run.png') });

await page.keyboard.press('Space');
await page.waitForTimeout(220);
report.airborne = await readHud();

await page.mouse.down();
await page.waitForTimeout(500);
await page.mouse.up();
await page.waitForTimeout(200);
report.afterFire = await readHud();
await page.screenshot({ path: resolve(outDir, 'hud-fire.png') });

await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');

// Fullscreen button lives inside the UI shadow root.
await page.evaluate(() => {
  const host = document.querySelector('#game-ui')?.querySelector('*');
  host?.shadowRoot?.querySelector('[data-action="fullscreen"]')?.click();
});
await page.waitForTimeout(700);
report.fullscreen = await page.evaluate(() => document.fullscreenElement !== null);

console.log(JSON.stringify(report, null, 2));
await browser.close();
