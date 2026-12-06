/**
 * Console-only probe. Never touches the mouse or keyboard: no pointer lock, no
 * clicks, no key presses. Pure headless chromium, reads [pilot-rig] /
 * [camera-rig] diagnostics and exits.
 */
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const URL = process.env.PROBE_URL ?? 'http://localhost:8080/';
const browser = await chromium.launch({
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan,UseSkiaRenderer',
    '--use-angle=default',
    '--ignore-gpu-blocklist',
  ],
});
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
const lines = [];
page.on('console', (m) => {
  const text = m.text();
  if (text.includes('[pilot-rig]') || text.includes('[camera-rig]')) lines.push(text.slice(0, 300));
  if (m.type() === 'error') lines.push(`ERR ${text.slice(0, 200)}`);
});
page.on('pageerror', (e) => lines.push(`PAGEERR ${String(e).slice(0, 200)}`));

await page.goto(URL, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
await page.waitForTimeout(Number(process.env.PROBE_WAIT ?? 12000));

const state = await page.evaluate(() => ({
  fps: document.querySelector('#forgeax-fps')?.textContent ?? 'n/a',
  text: (document.body.innerText ?? '').slice(0, 300),
}));

console.log(JSON.stringify({ lines, state }, null, 2));
await browser.close();
