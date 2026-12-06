/**
 * Read-only diagnostic: what actually judders while wall-running the concave
 * face of the curved wall.
 *
 * It does NOT change anything in the game. It runs the bowl the way
 * curved-wall-probe does and samples the pilot's *position* (not just the HUD
 * speed) with an in-page timestamp:
 *
 *   - `posSpeed` = distance between two samples / their own dt. The HUD `speed`
 *     is the commanded velocity; the position is what the KCC actually allowed.
 *     If the KCC is blocking, posSpeed collapses toward 0 while `speed` holds;
 *     if the contact geometry ripples, posSpeed oscillates around `speed`.
 *   - `d` = distance from the bowl centre. The collider ring is a 28-gon whose
 *     inner face is tangent at 6.50 m and whose seams sit at 6.51 m, so `d`
 *     shows whether the capsule rides exactly on the controller offset shell.
 *   - `travelDeg` = direction of that sample's step, so a faceted surface shows
 *     up as a stepwise heading instead of a smooth sweep.
 *
 * KNOWN LIMIT: the HUD posts every HUD_INTERVAL (1/12 s), so `pos` and `speed`
 * only move ~12 times a second. The facet ripple on this wall is now ~25 Hz
 * (55 segments, 0.35 m stride at 8.6 m/s) and used to be ~12 Hz (28 segments),
 * which means a HUD-level series aliases against it either way instead of
 * resolving it. This probe therefore reports the *path* (radial distance,
 * heading, speed) as evidence, not the judder itself; resolving the ripple
 * needs a per-frame channel inside the realm.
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
page.on('pageerror', (e) => errors.push(e.message));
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
    const num = (re) => Number((pos.match(re) ?? [])[1] ?? NaN);
    return {
      t: performance.now(),
      speed: Number(get('speed')),
      state: get('state'),
      x: num(/x\s*(-?\d+\.?\d*)/),
      y: num(/y\s*(-?\d+\.?\d*)/),
      z: num(/z\s*(-?\d+\.?\d*)/),
      hdg: num(/hdg\s*(-?\d+\.?\d*)/),
    };
  });

const CX = 0;
const CZ = -4.5;
const INNER_R = 6.5;
const distOf = (s) => Math.hypot(s.x - CX, s.z - CZ);

const move = (mx) =>
  page.evaluate((mx) => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    const ev = new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 0 });
    Object.defineProperty(ev, 'movementX', { value: mx });
    Object.defineProperty(ev, 'movementY', { value: 0 });
    canvas.dispatchEvent(ev);
    return true;
  }, mx);

const headingDelta = (a, b) => {
  let d = (((b - a) % 360) + 540) % 360 - 180;
  if (Object.is(d, -180)) d = 180;
  return d;
};

// ---- 1. measure the look sensitivity before the run, so the run itself is
//         never disturbed by a calibration nudge ---------------------------
await page.waitForTimeout(400);
const hA = (await read()).hdg;
await move(-60);
await page.waitForTimeout(140);
const hB = (await read()).hdg;
const degPerPx = Math.abs(headingDelta(hA, hB)) / 60 || 0.133;
const turnSign = Math.sign(headingDelta(hA, hB)) || 1;
await move(60 * turnSign); // put the view back where it was
await page.waitForTimeout(140);

// ---- 2. sprint north through the mouth, jump before the inner face --------
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
let near = null;
for (let i = 0; i < 160; i += 1) {
  await page.waitForTimeout(40);
  const s = await read();
  const d = distOf(s);
  if (s.z < CZ + 1 && d >= INNER_R - 1.5) {
    near = { x: s.x, z: s.z, d: +d.toFixed(2) };
    break;
  }
}

let attached = false;

// ---- 3. install a per-frame collector inside the page ---------------------
// The DOM read costs ~30 ms round-trip, which is far coarser than the motion
// being measured, so the series is collected by the page itself at display
// rate and read back once at the end.
const startCollector = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const w = window;
    w.__curveSamples = [];
    const tick = () => {
      const pos = get('pos');
      const num = (re) => Number((pos.match(re) ?? [])[1] ?? NaN);
      w.__curveSamples.push({
        t: performance.now(),
        speed: Number(get('speed')),
        state: get('state'),
        x: num(/x\s*(-?\d+\.?\d*)/),
        y: num(/y\s*(-?\d+\.?\d*)/),
        z: num(/z\s*(-?\d+\.?\d*)/),
        hdg: num(/hdg\s*(-?\d+\.?\d*)/),
      });
      w.__curveRaf = requestAnimationFrame(tick);
    };
    w.__curveRaf = requestAnimationFrame(tick);
    return true;
  });

const stopCollector = () =>
  page.evaluate(() => {
    const w = window;
    cancelAnimationFrame(w.__curveRaf);
    return w.__curveSamples ?? [];
  });

// ---- 4. jump, hold W, steer the view with the wall ------------------------
let raw = [];
if (near !== null) {
  await startCollector();
  await page.keyboard.press('Space');
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(50);
    const s = await read();
    if (s.state.startsWith('WALL')) {
      attached = true;
      break;
    }
  }
  if (attached) {
    let prev = await read();
    for (let i = 0; i < 40; i += 1) {
      await page.waitForTimeout(20);
      const s = await read();
      const dx = s.x - prev.x;
      const dz = s.z - prev.z;
      if (Math.hypot(dx, dz) >= 0.04) {
        // Keep the camera on the run direction, as a player in the bowl must.
        const want = ((Math.atan2(-dx, -dz) * 180) / Math.PI + 360) % 360;
        const err = headingDelta(s.hdg, want);
        const px = Math.max(-160, Math.min(160, Math.round((-err / degPerPx) * turnSign)));
        if (Math.abs(err) > 4 && px !== 0) await move(px);
        prev = s;
      }
    }
  }
  raw = await stopCollector();
}
const samples = raw;
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');

// ---- 3. analyse the attached stretch ------------------------------------
const wall = samples.filter((s) => s.state.startsWith('WALL'));
const rows = [];
for (let i = 1; i < wall.length; i += 1) {
  const a = wall[i - 1];
  const b = wall[i];
  const dt = (b.t - a.t) / 1000;
  if (!(dt > 1e-3)) continue;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const step = Math.hypot(dx, dz);
  rows.push({
    t: +(b.t - wall[0].t).toFixed(0),
    hud: b.speed,
    posSpeed: +(step / dt).toFixed(2),
    step: +step.toFixed(3),
    dtMs: +(dt * 1000).toFixed(0),
    d: +distOf(b).toFixed(3),
    travelDeg: +(((Math.atan2(-dx, -dz) * 180) / Math.PI + 360) % 360).toFixed(1),
  });
}

const speeds = rows.map((r) => r.posSpeed);
const sorted = [...speeds].sort((a, b) => a - b);
const mean = speeds.length ? speeds.reduce((s, v) => s + v, 0) / speeds.length : 0;
const dValues = rows.map((r) => r.d);
const turns = [];
for (let i = 1; i < rows.length; i += 1) {
  turns.push(Math.abs(headingDelta(rows[i - 1].travelDeg, rows[i].travelDeg)));
}

const report = {
  pass: attached && rows.length >= 10,
  errors,
  jumpAt: near,
  wallSamples: wall.length,
  rows,
  summary: {
    samples: rows.length,
    hudSpeedMean: +(rows.reduce((s, r) => s + r.hud, 0) / Math.max(1, rows.length)).toFixed(2),
    posSpeedMean: +mean.toFixed(2),
    posSpeedMin: sorted[0] ?? null,
    posSpeedP10: sorted[Math.floor(sorted.length * 0.1)] ?? null,
    posSpeedMax: sorted[sorted.length - 1] ?? null,
    posSpeedSigma: +Math.sqrt(
      speeds.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, speeds.length),
    ).toFixed(2),
    nearStalls: rows.filter((r) => r.step < 0.02).length,
    dMin: dValues.length ? Math.min(...dValues) : null,
    dMax: dValues.length ? Math.max(...dValues) : null,
    dSpread: dValues.length ? +(Math.max(...dValues) - Math.min(...dValues)).toFixed(3) : null,
    turnPerSampleDeg: turns.length
      ? +(turns.reduce((s, v) => s + v, 0) / turns.length).toFixed(2)
      : null,
    turnMaxDeg: turns.length ? +Math.max(...turns).toFixed(2) : null,
    sampleDtMs: +(rows.reduce((s, r) => s + r.dtMs, 0) / Math.max(1, rows.length)).toFixed(1),
  },
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'curve-stutter.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary, null, 2));
console.log(JSON.stringify({ pass: report.pass, jumpAt: report.jumpAt, wallSamples: report.wallSamples, errors }));
await browser.close();
