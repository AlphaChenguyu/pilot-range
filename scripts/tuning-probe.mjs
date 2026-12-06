/**
 * Runtime check for the feel retune: sprint toggle, hang time, slide entry and
 * the wall-run goal-speed model. Reads the HUD, which is the only thing the
 * presentation realm exposes.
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
const errors = [];
page.on('pageerror', (error) => errors.push(String(error.message).slice(0, 200)));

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
    return { speed: Number(get('speed')), state: get('state'), ammo: get('ammo') };
  });

// ---- 1. sprint toggle: tap Shift, let go, the run must persist ------------
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(1400);
const runningHeld = await read();
await page.keyboard.up('KeyW');

// Tap again to walk, same key never held.
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(1400);
const walking = await read();
await page.keyboard.up('KeyW');
await page.waitForTimeout(300);

// ---- 2. slide entry from a run -------------------------------------------
await page.keyboard.press('ShiftLeft'); // back to running
await page.keyboard.down('KeyW');
await page.waitForTimeout(1300);
const beforeSlide = await read();
await page.keyboard.down('ControlLeft');
await page.waitForTimeout(90);
const slideEntry = await read();
await page.keyboard.up('ControlLeft');
await page.keyboard.up('KeyW');

// ---- 3. hang time: airborne duration of one jump -------------------------
await page.waitForTimeout(600);
const hangStart = Date.now();
await page.keyboard.press('Space');
let sawAir = false;
let airFrames = 0;
for (let i = 0; i < 60; i += 1) {
  const s = await read();
  if (s.state.startsWith('AIR')) {
    sawAir = true;
    airFrames += 1;
  } else if (sawAir) break;
  await page.waitForTimeout(16);
}
const hangMs = Date.now() - hangStart;

// ---- 4. wall run: run into the long wall and hold ------------------------
await page.evaluate(() => document.querySelector('canvas')?.focus());
await page.keyboard.press('ShiftLeft'); // ensure running
await page.keyboard.down('KeyD');
await page.keyboard.down('KeyW');
await page.waitForTimeout(500);
await page.keyboard.press('Space');
const wallSamples = [];
for (let i = 0; i < 24; i += 1) {
  await page.waitForTimeout(100);
  const s = await read();
  wallSamples.push({ t: (i + 1) * 100, speed: s.speed, state: s.state });
  if (s.state.startsWith('WALLRUN')) {
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: resolve(outDir, 'tuning-wallrun.png') });
  }
}
await page.keyboard.up('KeyW');
await page.keyboard.up('KeyD');

// ---- 5. reload: must not throw, HUD ammo must climb back -----------------
await page.waitForTimeout(500);
await page.mouse.down();
await page.waitForTimeout(500);
await page.mouse.up();
const afterFire = await read();
await page.keyboard.press('KeyR');
await page.waitForTimeout(300);
const reloading = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  return root?.querySelector('[data-part="ammo-status"]')?.textContent?.trim() ?? '';
});

const wallRunSamples = wallSamples.filter((s) => s.state.startsWith('WALLRUN'));
const peak = wallRunSamples.length ? Math.max(...wallRunSamples.map((s) => s.speed)) : 0;
const tail = wallRunSamples.length ? wallRunSamples[wallRunSamples.length - 1].speed : 0;

const report = {
  sprintToggle: { running: runningHeld, walking },
  slide: { before: beforeSlide.speed, entry: slideEntry.speed, state: slideEntry.state },
  hangMs,
  airFrames,
  wallRun: {
    samples: wallRunSamples.length,
    peak,
    tail,
    curve: wallRunSamples.slice(0, 12).map((s) => s.speed),
  },
  ammo: { afterFire: afterFire.ammo, status: reloading },
  errors,
};

await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'tuning.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
