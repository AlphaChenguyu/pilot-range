/**
 * Headless probe: a wall run must never become a backwards wall slide.
 *
 * Attach to the long wall at speed, confirm the run holds while the input
 * keeps pointing along it, then release W and hold S. TTF2 peels the pilot
 * off the wall in that case — the run must not keep carrying them along the
 * surface. Pass: the forward phase stays on the wall, the reverse phase drops
 * within 400 ms, and the wall is not re-attached while S stays held.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.error('PAGEERROR:', e.message));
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
    const pos = get('pos');
    const x = Number((pos.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const y = Number((pos.match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return { speed: Number(get('speed')), state: get('state'), x, y, z };
  });

const isWall = (s) => s.state.startsWith('WALL');

// 1. Sprint north into the lane, then strafe east until the capsule presses
//    the long wall's west face.
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);
await page.keyboard.down('KeyD');
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || isWall(s)) break;
}

// 2. Jump onto the wall and wait for the attach.
await page.keyboard.press('Space');
let attach = null;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(60);
  const s = await read();
  if (isWall(s)) {
    attach = { ...s, t: i * 0.06 };
    break;
  }
}
await page.keyboard.up('KeyD');

if (attach === null) {
  console.log(JSON.stringify({ pass: false, reason: 'never attached to a wall' }));
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  await browser.close();
  process.exitCode = 1;
} else {
  // 3. Control phase: W is still held, so the run must keep going.
  const forward = [];
  for (let i = 0; i < 4; i += 1) {
    await page.waitForTimeout(80);
    forward.push(await read());
  }
  const forwardHeld = forward.every(isWall);

  // 4. Reverse phase: let go of W and hold S.
  await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyS');
  const t0 = Date.now();
  const reverse = [];
  let dropAt = null;
  let dropSample = null;
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(40);
    const s = await read();
    const t = (Date.now() - t0) / 1000;
    reverse.push({ t: Number(t.toFixed(3)), state: s.state, z: s.z, speed: s.speed });
    if (dropAt === null && !isWall(s)) {
      dropAt = t;
      dropSample = s;
    }
  }
  await page.keyboard.up('KeyS');
  await page.keyboard.up('ShiftLeft');

  // After the drop the wall must stay dropped while S is held: no attach /
  // peel-off churn every cooldown.
  const churn = dropAt === null ? reverse.filter((s) => s.state.startsWith('WALL')).length : reverse.filter((s) => s.t > dropAt && s.state.startsWith('WALL')).length;

  const report = {
    attach,
    forwardStates: forward.map((s) => s.state),
    forwardHeld,
    dropAt,
    dropState: dropSample?.state ?? null,
    churnWhileHoldingS: churn,
    reverseSamples: reverse,
    pass: forwardHeld && dropAt !== null && dropAt <= 0.4 && churn === 0,
  };
  console.log(JSON.stringify(report, null, 2));
  await page.screenshot({ path: resolve(outDir, 'wallrun-back.png') }).catch(() => {});
  if (!report.pass) process.exitCode = 1;
}
await browser.close();
