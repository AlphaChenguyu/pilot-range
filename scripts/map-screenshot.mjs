/**
 * One-off: overview screenshots of the simplified arena from the spawn, one per
 * quadrant (heading 0 = north, 90 = west on this HUD, so the labels follow the
 * HUD's own hdg readout).
 */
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
  let d = (((b - a) % 360) + 540) % 360 - 180;
  if (Object.is(d, -180)) d = 180;
  return d;
};

await page.waitForTimeout(400);
const h0 = await read();
await move(100, 2);
await page.waitForTimeout(160);
const h1 = await read();
const sign = headingDelta(h0, h1) === 0 ? 1 : Math.sign(headingDelta(h0, h1));
let hdg = h1;

/** Turn the view to `target` using the measured px -> heading scale. */
const degPerPx = Math.max(0.05, Math.abs(headingDelta(h0, h1)) / 200);
async function turnTo(target) {
  for (let i = 0; i < 30; i += 1) {
    const err = headingDelta(hdg, target);
    if (Math.abs(err) <= 5) break;
    const px = Math.min(400, Math.max(40, Math.round(Math.abs(err) / degPerPx)));
    await move(sign * Math.sign(err) * px, 1);
    await page.waitForTimeout(60);
    hdg = await read();
  }
  await page.waitForTimeout(220);
  return hdg;
}

const shots = [];
for (const [name, target] of [
  ['north', 0],
  ['west', 90],
  ['south', 180],
  ['east', 270],
]) {
  const got = await turnTo(target);
  await page.screenshot({ path: resolve(`.forgeax/smoke/map-${name}.png`) });
  shots.push({ name, target, hdg: got });
}
console.log(JSON.stringify({ shots }, null, 2));
await browser.close();
