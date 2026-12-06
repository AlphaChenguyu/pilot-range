#!/usr/bin/env node
/**
 * Dumps the host fatal diagnostics of the running preview into a UTF-8 file.
 * Usage: node scripts/dump-fatal.mjs [url] [waitMs]
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const waitMs = Number(process.argv[3] ?? 45000);
const out = resolve(import.meta.dirname, '../.forgeax/smoke/fatal.txt');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(url, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(waitMs);

const state = await page.evaluate(() => ({
  fps: document.getElementById('forgeax-fps')?.textContent ?? '',
  status: document.getElementById('forgeax-loading-status')?.textContent ?? '',
  fatal: document.getElementById('forgeax-fatal-details')?.textContent ?? '',
}));
await page.screenshot({ path: resolve(import.meta.dirname, '../.forgeax/smoke/last.png') });
await writeFile(out, `${JSON.stringify(state, null, 2)}\n\n=== console ===\n${logs.join('\n')}\n`, 'utf8');
console.log(`fps=${state.fps} status=${state.status} fatalChars=${state.fatal.length} -> ${out}`);
await browser.close();
