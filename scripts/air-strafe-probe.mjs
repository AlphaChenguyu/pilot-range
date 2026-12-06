/**
 * Headless probe for the two Titanfall-style additions:
 *
 *   A. air strafe  — holding a strafe key *and* turning must swing the heading
 *      through a real angle inside one hop without losing speed (the old model
 *      could only swing ~10 deg/s and ate speed on every degree);
 *   B. landing     — a slide hop that lands on flat ground keeps its speed for
 *      MOVE.landMomentumWindow instead of being ground to sprint speed at once.
 *
 * Both are driven with real keys, and the mouse turn is injected as
 * PointerLock `movementX` on the canvas (the same trick camera-look-probe uses).
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
await page.waitForTimeout(1400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pos = get('pos');
    const hdg = Number((pos.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return {
      speed: Number(get('speed')),
      state: get('state'),
      hp: Number(get('hp')),
      hdg,
      locked: document.pointerLockElement !== null,
    };
  });

/** Dispatch one synthetic pointer-lock mouse move on the canvas. */
const move = (mx, my = 0) =>
  page.evaluate(
    ({ mx, my }) => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return false;
      const ev = new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 0 });
      Object.defineProperty(ev, 'movementX', { value: mx });
      Object.defineProperty(ev, 'movementY', { value: my });
      canvas.dispatchEvent(ev);
      return true;
    },
    { mx, my },
  );

async function takeControl() {
  for (let i = 0; i < 4; i += 1) {
    await page.mouse.click(640, 360);
    await wait(250);
    if ((await read()).locked) return true;
  }
  return false;
}

const headingDelta = (a, b) => {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (Object.is(d, -180)) d = 180;
  return d;
};

const locked = await takeControl();
if (!locked) {
  console.log(JSON.stringify({ pass: false, reason: 'pointer lock not acquired', pageErrors }, null, 2));
  await browser.close();
  process.exitCode = 1;
} else {
  await wait(400);

  // ---- Phase A: air strafe inside one hop --------------------------------
  await page.keyboard.down('KeyW');
  await wait(1100);
  const running = await read();

  await page.keyboard.down('ControlLeft');
  await wait(160);
  const sliding = await read();
  await page.keyboard.press('Space'); // slide hop: leaves the ground at ~12 m/s
  await page.keyboard.up('ControlLeft');
  await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyA');

  const strafe = [];
  const hdgStart = sliding.hdg;
  for (let i = 0; i < 18; i += 1) {
    await move(-30, 0); // continuous mouse turn, ~127 deg/s
    await wait(24);
    strafe.push({ t: i * 24, ...(await read()) });
  }
  await page.keyboard.up('KeyA');

  const air = strafe.filter((s) => s.state.startsWith('AIR'));
  const turnDeg = air.length > 0 ? Math.abs(headingDelta(hdgStart, air[air.length - 1].hdg)) : 0;
  const airSpeeds = air.map((s) => s.speed);
  const minAirSpeed = airSpeeds.length > 0 ? Math.min(...airSpeeds) : 0;
  const maxAirSpeed = airSpeeds.length > 0 ? Math.max(...airSpeeds) : 0;

  // Settle back on the ground before the landing phase.
  await wait(900);
  const settled = await read();

  // ---- Phase B: landing keeps its momentum -------------------------------
  // Start from the spawn again: phase A leaves the pilot somewhere downrange
  // and possibly wall-running, which is not a fair starting point for a hop.
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(
    () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
    undefined,
    { timeout: 90000 },
  );
  await wait(1200);
  if (!(await takeControl())) throw new Error('pointer lock lost after reload');
  await wait(400);

  await page.keyboard.down('KeyW');
  await wait(1100);
  const beforeHop = await read();
  await page.keyboard.down('ControlLeft');
  await wait(160);
  const slidingB = await read();
  await page.keyboard.press('Space');
  await page.keyboard.up('ControlLeft');

  const landing = [];
  let landedAt = -1;
  let wasAir = false;
  let landingSpeed = 0;
  for (let i = 0; i < 90; i += 1) {
    await wait(20);
    const s = await read();
    landing.push({ t: i * 20, ...s });
    if (s.state.startsWith('AIR')) wasAir = true;
    if (wasAir && s.state.startsWith('GROUND') && landedAt < 0) {
      landedAt = i * 20;
      landingSpeed = s.speed;
    }
    if (landedAt >= 0 && i * 20 > landedAt + 500) break;
  }
  await page.keyboard.up('KeyW');

  const at = (ms) => {
    const target = landing.find((s) => s.t >= landedAt + ms);
    return target ? target.speed : null;
  };
  const speedAfter120 = at(120);
  const speedAfter450 = at(450);

  await mkdir(outDir, { recursive: true });
  await page.screenshot({ path: resolve(outDir, 'air-strafe.png') });

  const pass =
    air.length >= 4 &&
    turnDeg >= 25 &&
    minAirSpeed >= sliding.speed - 1.2 &&
    maxAirSpeed >= sliding.speed - 0.6 &&
    landedAt >= 0 &&
    landingSpeed >= 10 &&
    speedAfter120 >= 9.5 &&
    speedAfter450 !== null &&
    speedAfter450 <= landingSpeed - 2 &&
    pageErrors.length === 0;

  const report = {
    pass,
    running: { speed: running.speed, state: running.state },
    sliding: { speed: sliding.speed, state: sliding.state },
    strafe: {
      samples: air.length,
      turnDeg,
      minAirSpeed,
      maxAirSpeed,
      speeds: airSpeeds,
    },
    landing: {
      beforeHop: { speed: beforeHop.speed, state: beforeHop.state },
      slidingB: { speed: slidingB.speed, state: slidingB.state },
      sawAir: wasAir,
      landedAt,
      landingSpeed,
      speedAfter120,
      speedAfter450,
      settledSpeed: settled.speed,
      speeds: landing.filter((s) => landedAt >= 0 && s.t >= landedAt).map((s) => s.speed).slice(0, 24),
      states: landing.filter((s) => landedAt >= 0 && s.t >= landedAt).map((s) => s.state).slice(0, 24),
      airSpeeds: landing.filter((s) => s.state.startsWith('AIR')).map((s) => s.speed).slice(0, 16),
    },
    pageErrors,
  };
  await writeFile(resolve(outDir, 'air-strafe-probe.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (!pass) process.exitCode = 1;
}

await browser.close();
