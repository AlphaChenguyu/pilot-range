/**
 * Headless look-input probe: proves the camera only turns for real mouse
 * movement.
 *
 * Phases (all synthetic PointerLock deltas, dispatched on the canvas):
 *   A. a small, honest movement must turn the view;
 *   B. a single huge driver spike must be discarded;
 *   C. movement accumulated while the pointer was free must not leak into the
 *      frame that re-acquires the lock;
 *   D. a second of no input must not drift the heading at all.
 *
 * The heading is read from the HUD debug readout ("· hdg <deg>").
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
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pos = get('pos');
    const hdg = Number((pos.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const x = Number((pos.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const y = Number((pos.match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return {
      hdg,
      pos: [x, y, z],
      state: get('state'),
      locked: document.pointerLockElement !== null,
    };
  });

/** Shortest signed difference between two headings in degrees. */
const headingDelta = (a, b) => {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (Object.is(d, -180)) d = 180;
  return d;
};

/** Dispatch `count` synthetic pointer-lock moves of (mx, my) on the canvas. */
const move = (mx, my, count = 1) =>
  page.evaluate(
    ({ mx, my, count }) => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return false;
      for (let i = 0; i < count; i += 1) {
        const ev = new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 0 });
        Object.defineProperty(ev, 'movementX', { value: mx });
        Object.defineProperty(ev, 'movementY', { value: my });
        canvas.dispatchEvent(ev);
      }
      return true;
    },
    { mx, my, count },
  );

/** Take control of the pointer; retries because a headless click can be flaky. */
async function takeControl() {
  for (let i = 0; i < 4; i += 1) {
    await page.mouse.click(640, 360);
    await page.waitForTimeout(250);
    const s = await read();
    if (s.locked) return true;
  }
  return (await read()).locked;
}

const locked = await takeControl();
if (!locked) {
  console.log(JSON.stringify({ pass: false, reason: 'pointer lock not acquired', pageErrors }, null, 2));
  await browser.close();
  process.exitCode = 1;
} else {
  // Let the post-lock quiet window expire before measuring anything.
  await page.waitForTimeout(400);

  // ---- D: idle drift -----------------------------------------------------
  const beforeIdle = await read();
  await page.waitForTimeout(1000);
  const afterIdle = await read();
  const idleDelta = headingDelta(beforeIdle.hdg, afterIdle.hdg);

  // ---- A: honest movement turns the view --------------------------------
  await move(8, 0, 5); // 40 px x 0.0022 rad/px = ~5 deg
  await page.waitForTimeout(220);
  const afterMove = await read();
  const honestDelta = headingDelta(afterIdle.hdg, afterMove.hdg);

  // ---- B: a driver spike is discarded -----------------------------------
  await move(4000, 0);
  await page.waitForTimeout(220);
  const afterSpike = await read();
  const spikeDelta = headingDelta(afterMove.hdg, afterSpike.hdg);

  // ---- C: free-pointer travel must not leak into the re-lock ------------
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForTimeout(200);
  await move(2500, 0, 3); // cursor swept while the pointer was free
  await page.waitForTimeout(80);
  const relocked = await takeControl();
  await page.waitForTimeout(300);
  const afterRelock = await read();
  const relockDelta = headingDelta(afterSpike.hdg, afterRelock.hdg);

  await mkdir(outDir, { recursive: true });
  await page.screenshot({ path: resolve(outDir, 'camera-look.png') });

  const report = {
    pass:
      idleDelta === 0 &&
      Math.abs(honestDelta) >= 3 &&
      Math.abs(honestDelta) <= 8 &&
      Math.abs(spikeDelta) <= 1 &&
      relocked &&
      Math.abs(relockDelta) <= 1 &&
      Math.abs(afterRelock.pos[0] - afterSpike.pos[0]) < 0.05,
    idleDeltaDeg: idleDelta,
    honestDeltaDeg: honestDelta,
    spikeDeltaDeg: spikeDelta,
    relockDeltaDeg: relockDelta,
    relocked,
    headings: {
      idle: [beforeIdle.hdg, afterIdle.hdg],
      move: afterMove.hdg,
      spike: afterSpike.hdg,
      relock: afterRelock.hdg,
    },
    pageErrors,
  };
  await writeFile(resolve(outDir, 'camera-look-probe.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 1;
}

await browser.close();
