/**
 * First-person body probe.
 *
 * Checks the two-model split: the pilot body is `Visibility: hidden` at runtime,
 * so the eye must show the level and the rifle arms without any chest/shoulder
 * back-faces, while the ground shadow (if cast shadows still run for hidden
 * renderables) stays.
 *
 * Usage: PLAYWRIGHT_BROWSERS_PATH=D:/ms-playwright PROBE_URL=http://127.0.0.1:PORT/ node scripts/verify-fp-body.mjs
 */
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const URL = process.env.PROBE_URL ?? 'http://127.0.0.1:5173/';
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
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
const consoleErrs = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrs.push(m.text().slice(0, 160));
  if (m.text().includes('[camera-rig]')) consoleErrs.push(`LOG ${m.text()}`);
});

await page.goto(URL, { waitUntil: 'domcontentloaded' });
let ready = true;
try {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('#forgeax-fps');
      const value = Number.parseFloat((el?.textContent ?? '').replace(/[^\d.]/g, ''));
      return Number.isFinite(value) && value > 20;
    },
    null,
    { timeout: 90000 },
  );
  // The rig loads asynchronously after the first frames; let it settle.
  await page.waitForTimeout(2500);
} catch {
  ready = false;
  await page.screenshot({ path: `${OUT}/fp-body-notready.png` });
  const text = await page.evaluate(() => (document.body.innerText ?? '').slice(0, 400));
  console.log(JSON.stringify({ ready, text, errs: errs.slice(0, 5), consoleErrs: consoleErrs.slice(0, 5) }, null, 2));
  await browser.close();
  process.exit(0);
}
await page.waitForTimeout(2000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);
const lockState = await page.evaluate(() => ({
  locked: document.pointerLockElement !== null,
  target: document.pointerLockElement?.tagName ?? null,
}));
console.log(JSON.stringify({ lockState }));
await page.screenshot({ path: `${OUT}/fp-body-idle.png` });

await page.mouse.move(640, 360, { steps: 4 });
await page.mouse.move(640, 700, { steps: 26 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/fp-body-lookdown.png` });

await page.mouse.move(640, 260, { steps: 20 });
await page.waitForTimeout(600);
await page.keyboard.down('KeyW');
await page.waitForTimeout(900);
await page.keyboard.up('KeyW');
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/fp-body-walk.png` });

await page.keyboard.press('KeyV');
await page.waitForTimeout(1400);
await page.screenshot({ path: `${OUT}/tp-body.png` });

await page.mouse.move(640, 360, { steps: 4 });
await page.mouse.move(980, 360, { steps: 16 });
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/tp-body-turn.png` });

await page.keyboard.press('KeyV');
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/fp-body-back.png` });

console.log(JSON.stringify({ errs: errs.slice(0, 3), consoleErrs: consoleErrs.slice(0, 3) }, null, 2));
await browser.close();
