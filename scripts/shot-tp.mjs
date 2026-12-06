#!/usr/bin/env node
/**
 * Headless third-person capture. Never touches the host cursor: the browser is
 * its own headless process, so the click/keypresses stay inside it.
 *
 * Locks the pointer, presses V, waits for the rig to settle, then captures the
 * third-person frame plus one turned frame. Prints the FPS readout, the lock
 * state and every console/page error so a bad frame is diagnosable from stdout.
 *
 * Usage: node scripts/shot-tp.mjs [url]
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? process.env.PROBE_URL ?? 'http://localhost:8080/';
const outDir = resolve(import.meta.dirname, '../.forgeax/smoke');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan,UseSkiaRenderer',
    '--use-angle=default',
    '--ignore-gpu-blocklist',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
const logs = [];
page.on('console', (m) => {
  const text = m.text();
  if (text.startsWith('[tp]') || text.startsWith('[viewmodel]')) logs.push(text.slice(0, 220));
  if (m.type() === 'error') errors.push(text.slice(0, 200));
});
page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 200)}`));

const report = { url, fps: null, locked: false, shots: [], errors, logs };

try {
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page
    .waitForFunction(() => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''), undefined, {
      timeout: 90000,
    })
    .catch(() => {});
  await page.waitForTimeout(2500);
  report.fps = (await page.textContent('#forgeax-fps').catch(() => '')) ?? '';

  const shot = async (name) => {
    const path = resolve(outDir, `${name}.png`);
    await page.screenshot({ path });
    report.shots.push(path);
  };

  await page.mouse.click(640, 360);
  await page.waitForTimeout(400);
  report.locked = await page.evaluate(() => document.pointerLockElement !== null);

  await page.keyboard.press('KeyV');
  await page.waitForTimeout(1200);
  await shot('tp-idle');

  // Turn away from the spawn wall so the pull-back raycast is unobstructed.
  await page.evaluate(() => {
    const el = document.querySelector('canvas');
    el?.dispatchEvent(new MouseEvent('mousemove', { movementX: 420, bubbles: true }));
  });
  await page.mouse.move(900, 360);
  await page.waitForTimeout(600);
  await shot('tp-turned');

  // Walk forward: proves locomotion changes the pose, not just the idle sway.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(900);
  await shot('tp-walk');
  await page.keyboard.up('KeyW');

  report.fpsAfter = (await page.textContent('#forgeax-fps').catch(() => '')) ?? '';
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  await writeFile(resolve(outDir, 'tp-report.json'), JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
}

console.log(JSON.stringify(report, null, 2));
