#!/usr/bin/env node
/** Runs the app in a HEADED browser to test if the failure is headless-specific. */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');

const browser = await chromium.launch({ channel: 'msedge', headless: false });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(base, { waitUntil: 'load' });
try {
  await page.waitForFunction(
    () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
    undefined,
    { timeout: 60000 },
  );
  console.log('APP STARTED (headed)');
} catch {
  console.log('APP FAILED (headed)');
}
const state = await page.evaluate(() => ({
  fps: document.getElementById('forgeax-fps')?.textContent ?? '',
  status: document.getElementById('forgeax-loading-status')?.textContent ?? '',
  fatal: (document.getElementById('forgeax-fatal-details')?.textContent ?? '').slice(0, 200),
}));
console.log(JSON.stringify(state));
await mkdir(outDir, { recursive: true });
await page.screenshot({ path: resolve(outDir, 'headed.png') });
await writeFile(resolve(outDir, 'headed.json'), JSON.stringify(state));
await browser.close();
