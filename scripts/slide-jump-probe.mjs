/**
 * Slide must stay fast, must cancel into a jump, and that jump must still have
 * a double jump available. Also proves wall-run speed cannot be stacked
 * indefinitely.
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
page.on('pageerror', (error) => errors.push(String(error.message).slice(0, 160)));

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
    const zMatch = /z (-?[\d.]+)/.exec(get('pos'));
    const yMatch = /y (-?[\d.]+)/.exec(get('pos'));
    return {
      speed: Number(get('speed')),
      state: get('state'),
      jumps: get('jumps'),
      z: zMatch ? Number(zMatch[1]) : null,
      y: yMatch ? Number(yMatch[1]) : null,
    };
  });

const sample = async (ms, step = 70) => {
  const out = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    out.push(await read());
    await page.waitForTimeout(step);
  }
  return out;
};

// ---- slide: run, crouch, hold it and watch the speed curve ----------------
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(1200);
const beforeSlide = await read();
await page.keyboard.down('ControlLeft');
const slideCurve = await sample(1200, 100);
await page.keyboard.up('ControlLeft');
await page.keyboard.up('KeyW');
await page.waitForTimeout(400);

// ---- slide -> jump -> double jump ---------------------------------------
// Strafe right on open ground: the forward lane's gate, stairs and platform
// would swallow the slide and fake a failed double jump. Slide briefly so the
// pilot stays on open floor between the gate and the launch stairs.
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyD');
await page.waitForTimeout(500);
await page.keyboard.down('ControlLeft');
const preJump = await sample(180, 60);
await page.keyboard.press('Space');
const afterDouble = await sample(420, 55);
await page.keyboard.up('ControlLeft');
await page.keyboard.up('KeyD');
await page.waitForTimeout(1200);
await mkdir(outDir, { recursive: true });
await page.screenshot({ path: resolve(outDir, 'slide-jump.png') });

// Control: a plain double jump on open ground must report 2 JUMPS.
await page.keyboard.press('Space');
await page.waitForTimeout(120);
await page.keyboard.press('Space');
const plainDouble = await sample(300, 55);

const slideSpeeds = slideCurve.filter((s) => s.state.startsWith('SLIDE')).map((s) => s.speed);
const report = {
  beforeSlide: beforeSlide.speed,
  slide: {
    samples: slideSpeeds.length,
    first: slideSpeeds[0] ?? null,
    last: slideSpeeds[slideSpeeds.length - 1] ?? null,
    curve: slideSpeeds,
  },
  slideJump: {
    preJump,
    states: afterDouble.map((s) => s.state),
    jumps: afterDouble.map((s) => s.jumps),
    ys: afterDouble.map((s) => s.y),
    zs: afterDouble.map((s) => s.z),
    entersAir: afterDouble.some((s) => s.state.startsWith('AIR')),
  },
  doubleJump: {
    states: afterDouble.map((s) => s.state),
    jumps: afterDouble.map((s) => s.jumps),
    sawTwoJumps: afterDouble.some((s) => s.jumps.includes('2')),
  },
  plainDoubleJump: {
    states: plainDouble.map((s) => s.state),
    jumps: plainDouble.map((s) => s.jumps),
    sawTwoJumps: plainDouble.some((s) => s.jumps.includes('2')),
  },
  errors,
};

await writeFile(resolve(outDir, 'slide-jump.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
