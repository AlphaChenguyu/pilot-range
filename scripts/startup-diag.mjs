#!/usr/bin/env node
/**
 * Deep startup diagnosis: captures failed/pend network requests, console
 * output and the loading status over time to see where bootstrap stalls.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const out = resolve(import.meta.dirname, '../.forgeax/smoke/startup-diag.txt');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const lines = [];
page.on('console', (m) => lines.push(`[console.${m.type()}] ${m.text()}\n${m.location()?.url ?? ''}`));
page.on('pageerror', (e) => lines.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => lines.push(`[requestfailed] ${r.url()} :: ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) lines.push(`[http ${r.status()}] ${r.url()}`); });

await page.goto(url, { waitUntil: 'load', timeout: 60000 });
for (let i = 0; i < 10; i += 1) {
  await page.waitForTimeout(6000);
  const s = await page.evaluate(() => ({
    fps: document.getElementById('forgeax-fps')?.textContent ?? '',
    status: document.getElementById('forgeax-loading-status')?.textContent ?? '',
    fatal: (document.getElementById('forgeax-fatal-details')?.textContent ?? '').slice(0, 300),
  }));
  lines.push(`[t+${(i + 1) * 6}s] fps="${s.fps}" status="${s.status}" fatal="${s.fatal}"`);
}
await browser.close();
await writeFile(out, lines.join('\n') + '\n', 'utf8');
console.log(lines.slice(-14).join('\n'));
