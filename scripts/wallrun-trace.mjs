/**
 * Step-by-step movement trace to calibrate the wall-run probe: prints HUD
 * state after each input phase so the strafe timing can be tuned.
 */
import { createRequire } from 'node:module';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const g = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pos = g('pos');
    const p = (label) => Number((pos.match(new RegExp(`${label}\\s*(-?\\d+\\.?\\d*)`)) ?? [])[1] ?? NaN);
    return { speed: Number(g('speed')), state: g('state'), x: p('x'), y: p('y'), z: p('z') };
  });

await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);
console.log('after W400  ', JSON.stringify(await read()));

await page.keyboard.down('KeyD');
for (let i = 0; i < 10; i += 1) {
  await page.waitForTimeout(100);
  console.log(`D ${i * 100 + 100}ms`, JSON.stringify(await read()));
}
await page.keyboard.up('KeyD');
await page.keyboard.press('Space');
for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(90);
  console.log(`air ${i * 90 + 90}ms`, JSON.stringify(await read()));
}
await page.keyboard.up('KeyW');
await browser.close();
