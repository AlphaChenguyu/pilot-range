/** One-off: screenshot the curved wall from spawn (camera turned to hdg ~99). */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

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
await page.waitForTimeout(600);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const pos = root?.querySelector('[data-part="pos"]')?.textContent?.trim() ?? '';
    return Number((pos.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
  });

const move = (mx, count = 1) =>
  page.evaluate(
    ({ mx, count }) => {
      const canvas = document.querySelector('canvas');
      for (let i = 0; i < count; i += 1) {
        const ev = new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 0 });
        Object.defineProperty(ev, 'movementX', { value: mx });
        Object.defineProperty(ev, 'movementY', { value: 0 });
        canvas.dispatchEvent(ev);
      }
      return true;
    },
    { mx, count },
  );
const headingDelta = (a, b) => {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (Object.is(d, -180)) d = 180;
  return d;
};

await page.waitForTimeout(400);
const h0 = await read();
await move(100, 2);
await page.waitForTimeout(150);
const h1 = await read();
const sign = headingDelta(h0, h1) === 0 ? 1 : Math.sign(headingDelta(h0, h1));
let hdg = h1;
for (let i = 0; i < 40; i += 1) {
  const err = headingDelta(hdg, 99);
  if (Math.abs(err) <= 4) break;
  await move(Math.sign(err) * sign * Math.min(130, Math.abs(err) * 7.5), 2);
  await page.waitForTimeout(120);
  hdg = await read();
}
await page.waitForTimeout(400);
await page.screenshot({ path: resolve('.forgeax/smoke/curved-wall-view.png') });
console.log(JSON.stringify({ hdg }));
await browser.close();
