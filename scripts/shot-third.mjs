/**
 * One job: load the built game, settle, press V, screenshot the third person.
 * Kept separate from verify-fp-body.mjs because that probe's readiness
 * condition (first sight of a numeric FPS) fires before the engine settles.
 */
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const URL = process.env.PROBE_URL ?? 'http://localhost:8080/';
const OUT = process.cwd().replace(/\\/g, '/') + '/.forgeax/smoke';

const browser = await chromium.launch({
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
page.on('console', (m) => {
  const text = m.text();
  if (text.includes('[camera-rig]') || text.includes('[pilot-rig]')) logs.push(text.slice(0, 200));
  if (m.type() === 'error') logs.push(`ERR ${text.slice(0, 200)}`);
});
page.on('pageerror', (e) => logs.push(`PAGEERR ${String(e).slice(0, 200)}`));

await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
await page.waitForFunction(
  () => {
    const el = document.querySelector('#forgeax-fps');
    const value = Number.parseFloat((el?.textContent ?? '').replace(/[^\d.]/g, ''));
    return Number.isFinite(value) && value > 60;
  },
  null,
  { timeout: 90000 },
);
await page.waitForTimeout(4000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/fp-fresh.png` });
await page.keyboard.press('KeyV');
await page.waitForTimeout(2500);
await page.screenshot({ path: `${OUT}/tp-fresh.png` });
const fps = await page.evaluate(
  () => document.querySelector('#forgeax-fps')?.textContent ?? 'n/a',
);
console.log(JSON.stringify({ fps, logs: logs.slice(0, 6) }));
await browser.close();
