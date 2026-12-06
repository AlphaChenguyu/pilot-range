/**
 * Exact player key sequence for "slide then jump": hold W the whole time, hold
 * Ctrl to slide, press Space without releasing either. Prints a dense timeline
 * so a swallowed jump is obvious.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(base, { waitUntil: 'load' });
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
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    return { speed: Number(get('speed')), state: get('state'), jumps: get('jumps') };
  });

const timeline = [];
const tick = async (label) => {
  const s = await read();
  timeline.push({ label, t: Date.now() - t0, ...s });
};
const t0 = Date.now();

// Sprint toggle on, then run forward holding W (never released).
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(1200);
await tick('running');

// Slide: hold Ctrl, never release it.
await page.keyboard.down('ControlLeft');
for (let i = 0; i < 4; i += 1) {
  await page.waitForTimeout(60);
  await tick('sliding');
}

// Jump while still holding W + Ctrl.
await page.keyboard.press('Space');
for (let i = 0; i < 4; i += 1) {
  await page.waitForTimeout(55);
  await tick('after-jump');
}

// Second press while still rising: the double jump.
await page.keyboard.press('Space');
for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(55);
  await tick('after-second-jump');
}
await page.keyboard.up('ControlLeft');
await page.keyboard.up('KeyW');

const states = timeline.map((s) => s.state);
const report = {
  timeline,
  sawSlide: states.some((s) => s.startsWith('SLIDE')),
  sawAir: states.some((s) => s.startsWith('AIR')),
  sawTwoJumps: timeline.some((s) => s.jumps.includes('2')),
  stateOrder: [...new Set(states)],
};
await mkdir(outDir, { recursive: true });
await page.screenshot({ path: resolve(outDir, 'slide-jump-exact.png') });
await writeFile(resolve(outDir, 'slide-jump-exact.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
