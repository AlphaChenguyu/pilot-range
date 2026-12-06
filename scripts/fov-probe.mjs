/**
 * Headless probe for the camera lens: starting to move must widen the FOV in a
 * ramp, not in one frame.
 *
 * The old code wrote the raw speed target into the camera every frame, so the
 * whole +2.7 deg of the sprint kick arrived within a frame or two of pressing
 * W — the "why does the FOV jump as soon as I move" report. The fix routes the
 * target through an exponential approach (assets/gameplay/fov.ts); this probe
 * samples the HUD readout (12 Hz) and asserts the change is spread over
 * several ticks with no single step large enough to read as a punch.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Base lens in degrees, BASE_FOV = 1.28 rad. */
const BASE_FOV_DEG = (1.28 * 180) / Math.PI;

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
    const num = (re) => Number(((pos.match(re) ?? [])[1] ?? 'NaN'));
    return {
      speed: Number(get('speed')),
      state: get('state'),
      hp: Number(get('hp')),
      fov: num(/fov\s*(-?\d+\.?\d*)/),
      locked: document.pointerLockElement !== null,
    };
  });

async function takeControl() {
  for (let i = 0; i < 4; i += 1) {
    await page.mouse.click(640, 360);
    await wait(250);
    if ((await read()).locked) return true;
  }
  return false;
}

/** Sample the HUD for `ms`. */
async function sample(ms) {
  const started = Date.now();
  const series = [];
  while (Date.now() - started < ms) {
    const s = await read();
    series.push({ t: Date.now() - started, speed: s.speed, fov: s.fov, state: s.state });
    await wait(20);
  }
  return series;
}

/** Largest change between two consecutive HUD ticks (repeats are skipped). */
function maxStep(series) {
  let worst = 0;
  let from = null;
  for (const s of series) {
    if (!Number.isFinite(s.fov)) continue;
    if (from === null) {
      from = s.fov;
      continue;
    }
    if (s.fov !== from) {
      worst = Math.max(worst, Math.abs(s.fov - from));
      from = s.fov;
    }
  }
  return Math.round(worst * 100) / 100;
}

/** Time, in ms, until the value first reaches `fraction` of the total change. */
function timeToFraction(series, fraction) {
  const finite = series.filter((s) => Number.isFinite(s.fov));
  if (finite.length === 0) return -1;
  const start = finite[0].fov;
  const end = finite[finite.length - 1].fov;
  const goal = start + (end - start) * fraction;
  for (const s of finite) {
    if (end >= start ? s.fov >= goal : s.fov <= goal) return s.t;
  }
  return -1;
}

const out = { pass: false, baseFovDeg: Math.round(BASE_FOV_DEG * 10) / 10, pageErrors };

if (!(await takeControl())) {
  out.reason = 'pointer lock not acquired';
  await browser.close();
  process.exitCode = 1;
} else {
  await wait(400);

  // ---- A: standing still -------------------------------------------------
  const standing = await read();
  out.standingFov = standing.fov;
  await wait(300);
  out.standingDrift = Math.round((Math.abs((await read()).fov - standing.fov) + Number.EPSILON) * 100) / 100;

  // ---- B: the first step of a sprint ------------------------------------
  // Sprint is a toggle: one tap, then W.
  await page.keyboard.press('ShiftLeft');
  await wait(60);
  const series = sample(1200);
  await page.keyboard.down('KeyW');
  const ramp = await series;
  await page.keyboard.up('KeyW');

  const first = ramp.find((s) => Number.isFinite(s.fov));
  const last = [...ramp].reverse().find((s) => Number.isFinite(s.fov));
  out.ramp = {
    from: first?.fov,
    to: last?.fov,
    delta: Math.round(((last?.fov ?? 0) - (first?.fov ?? 0)) * 100) / 100,
    maxStep: maxStep(ramp),
    msTo90: timeToFraction(ramp, 0.9),
    peakSpeed: Math.max(...ramp.map((s) => s.speed)),
    series: ramp.map((s) => [s.t, s.speed, s.fov]),
  };

  // ---- C: stopping brings it back ---------------------------------------
  await wait(1200);
  const settle = await sample(900);
  out.settle = {
    fov: settle[settle.length - 1]?.fov,
    maxStep: maxStep(settle),
    driftFromBase:
      Math.round(Math.abs((settle[settle.length - 1]?.fov ?? 0) - BASE_FOV_DEG) * 100) / 100,
  };

  // ---- D: sliding still engages, and the lens stays smooth through it -----
  // The dip itself is a target-level rule (unit-tested in fov.test.ts); out
  // here the slide also raises speed, which widens the lens, so an absolute
  // "must go down" check would be measuring the wrong thing. What matters for
  // this probe is that a slide produces no lens pop and still triggers.
  await page.keyboard.down('KeyW');
  await wait(1300);
  const plateau = (await read()).fov;
  const dipping = sample(900);
  await page.keyboard.down('ControlLeft');
  const slide = await dipping;
  await page.keyboard.up('ControlLeft');
  await page.keyboard.up('KeyW');
  out.slide = {
    plateau,
    enteredSlide: slide.some((s) => s.state.toLowerCase().includes('slide')),
    peakSpeed: Math.max(...slide.map((s) => s.speed)),
    maxFov: Math.max(...slide.filter((s) => Number.isFinite(s.fov)).map((s) => s.fov)),
    minFov: Math.min(...slide.filter((s) => Number.isFinite(s.fov)).map((s) => s.fov)),
    maxStep: maxStep(slide),
  };

  // ---- verdict ----------------------------------------------------------
  const checks = {
    // The lens must start exactly at base and not drift while idle.
    standsAtBase: Math.abs(out.standingFov - BASE_FOV_DEG) < 0.4 && out.standingDrift <= 0.2,
    // The kick itself is still there: ~2.7 deg at sprint.
    kickVisible: out.ramp.delta > 1.6,
    // ...but no single HUD tick may carry the whole thing (was ~2.7).
    noPop: out.ramp.maxStep <= 1.6,
    // Spread over a ramp a human reads as acceleration, not a zoom.
    ramps: out.ramp.msTo90 >= 100 && out.ramp.msTo90 <= 800,
    returnsToBase: out.settle.driftFromBase < 0.6,
    settleNoPop: out.settle.maxStep <= 1.6,
    // Slide still triggers, and its lens change stays inside one smooth ramp.
    slideEngaged: out.slide.enteredSlide,
    slideNoPop: out.slide.maxStep <= 1.6,
    slideBounded: out.slide.maxFov - out.slide.minFov <= 3.5,
    noPageErrors: pageErrors.length === 0,
  };
  out.checks = checks;
  out.pass = Object.values(checks).every(Boolean);

  await mkdir(outDir, { recursive: true });
  await page.screenshot({ path: resolve(outDir, 'fov.png') });
  await writeFile(resolve(outDir, 'fov-probe.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify(out, null, 2));
  if (!out.pass) process.exitCode = 1;
  await browser.close();
}
