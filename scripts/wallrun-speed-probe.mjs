/**
 * Headless probe: the speed numbers of a wall run and of the kick that leaves
 * it, read from the HUD of the real build.
 *
 * The complaint this pins down is "the speed jumps": attaching used to multiply
 * by 1.22 and a kick used to add the whole outward impulse on top of the
 * tangent, so one frame carried 8.6 -> 13 m/s. The run should now hold a goal
 * speed of 8, the attach nudge should stay under ~0.5 m/s, and the kick may
 * only exceed the speed the pilot arrived with by wallKickBoost (1.06).
 *
 * Pass:
 *   1. the run holds ~8 m/s (7.5..8.8 after the entry frames),
 *   2. the kick leaves the wall,
 *   3. the kick peak stays under 9.6 m/s (goal * wallKickBoost + HUD rounding),
 *      i.e. a kick never throws the pilot at the 11.2 ceiling.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = '.forgeax/smoke';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.error('PAGEERROR:', e.message);
});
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
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return { speed: Number(get('speed')), state: get('state'), x, z };
  });

// 1. Sprint north, then strafe east into the long wall's west face.
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);
await page.keyboard.down('KeyD');
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || s.state.startsWith('WALL')) break;
}

// 2. Jump to attach and keep W held: the run travels north, the view is north.
await page.keyboard.press('Space');
let attach = null;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(50);
  const s = await read();
  if (s.state.startsWith('WALL')) {
    attach = { x: s.x, z: s.z, speed: s.speed };
    break;
  }
}

let result;
if (attach === null) {
  result = { pass: false, reason: 'never attached to the long wall' };
} else {
  // 3. Hold the run for ~0.7 s and watch the speed settle on the goal.
  const wall = [];
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(55);
    const s = await read();
    if (!s.state.startsWith('WALL')) break;
    wall.push(s.speed);
  }
  const wallPeak = wall.length ? Math.max(...wall) : 0;
  const wallTail = wall.length ? wall[wall.length - 1] : 0;

  // 4. Kick off and catch the peak before gravity/air drag touch it.
  await page.keyboard.press('Space');
  const after = [];
  for (let i = 0; i < 9; i += 1) {
    await page.waitForTimeout(35);
    const s = await read();
    after.push({ speed: s.speed, state: s.state });
  }
  const leftWall = after.some((s) => !s.state.startsWith('WALL'));
  const kickPeak = Math.max(...after.map((s) => s.speed));

  const pass =
    wall.length >= 6 &&
    wallTail >= 7.5 &&
    wallTail <= 8.8 &&
    leftWall &&
    kickPeak <= 9.6 &&
    kickPeak >= 7 &&
    errors.length === 0;

  result = {
    attach,
    wall,
    wallPeak,
    wallTail,
    kick: { peak: kickPeak, samples: after },
    leftWall,
    errors,
    pass,
  };
  if (!pass) {
    result.reason =
      wall.length < 6
        ? 'the run did not hold long enough to measure'
        : wallTail < 7.5 || wallTail > 8.8
          ? `the run settled at ${wallTail} m/s instead of ~8`
          : !leftWall
            ? 'the kick never left the wall'
            : kickPeak > 9.6
              ? `the kick spiked to ${kickPeak} m/s`
              : 'the kick lost too much speed';
  }
}

await page.keyboard.up('KeyW');
await page.keyboard.up('KeyD');
await page.keyboard.up('ShiftLeft');
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'wallrun-speed.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
await page.screenshot({ path: resolve(outDir, 'wallrun-speed.png') }).catch(() => {});
await browser.close();
if (result.pass !== true) process.exitCode = 1;
