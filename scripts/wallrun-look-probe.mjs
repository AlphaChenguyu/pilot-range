/**
 * Headless probe: a wall run ends when the CAMERA turns away from it.
 *
 * Phases:
 *   A  sprint into the long wall and attach (W+D, then drop D),
 *   B  control: keep W held — the run must hold (forward commitment intact),
 *   C  control: release every direction key, hold still — the run must STILL
 *      hold, so a later drop can only be blamed on the camera,
 *   D  turn the view ~180 degrees with no key held — the run must peel off
 *      while the heading is clearly behind the run direction, and it must not
 *      pay the time-out exit boost,
 *   E  stay put — no silent re-attach.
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
await page.waitForTimeout(600);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const pos = get('pos');
    const x = Number((pos.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const y = Number((pos.match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const hdg = Number((pos.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return { speed: Number(get('speed')), state: get('state'), x, y, z, hdg };
  });

const isWall = (s) => s.state.startsWith('WALL');

/** Synthetic pointer-lock move: `mx` pixels per event, `count` events. */
const move = (mx, count = 1) =>
  page.evaluate(
    ({ mx, count }) => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return false;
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

// ---- A: sprint into the lane, strafe onto the long wall, jump ------------
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);
await page.keyboard.down('KeyD');
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || isWall(s)) break;
}
await page.keyboard.press('Space');

let attach = null;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(60);
  const s = await read();
  if (isWall(s)) {
    attach = { ...s, t: +(i * 0.06).toFixed(2) };
    break;
  }
}
await page.keyboard.up('KeyD');

const report = { attach };
if (attach === null) {
  report.pass = false;
  report.reason = 'never attached to a wall';
} else {
  // ---- B: W still held -> the run must hold ------------------------------
  // Kept short on purpose: the run is a 22 m wall and the pilot attaches about
  // 7 m from its north end, so every 100 ms spent here is 100 ms less runway
  // for the turn below. Two samples is still "it held while W was held".
  const forward = [];
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(60);
    forward.push(await read());
  }
  report.forwardStates = forward.map((s) => s.state);
  report.forwardHeld = forward.every(isWall);

  // ---- C: no key held at all -> the run must STILL hold ------------------
  await page.keyboard.up('KeyW');
  const idleSamples = [];
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(45);
    const s = await read();
    idleSamples.push({ d: +((i + 1) * 0.045).toFixed(2), state: s.state, speed: s.speed });
  }
  report.idleHeld = idleSamples.every((s) => s.state.startsWith('WALL'));
  report.idleSamples = idleSamples;

  const beforeTurn = await read();
  report.hdgBefore = beforeTurn.hdg;
  report.speedBefore = beforeTurn.speed;

  // ---- D: turn the view past the run, no key held ------------------------
  // The peel needs ~93 degrees (wallFacingDropDot), so the turn only has to
  // cover ~120 with a few degrees of slack — the wall ends ~4 m down-range.
  // Nothing here assumes a sensitivity: one 80 px nudge measures degrees per
  // pixel, then the turn is fed in <=300 px chunks (the look guard clamps a
  // frame at 420 px and the HUD heading lags a render frame).
  const turnStart = Date.now();
  await move(80, 1);
  await page.waitForTimeout(45);
  const probed = await read();
  const probeDelta = headingDelta(beforeTurn.hdg, probed.hdg);
  const stepSign = probeDelta === 0 ? 1 : Math.sign(probeDelta);
  const degPerPx = Math.max(0.05, Math.abs(probeDelta) / 80);
  let hdg = probed.hdg;
  const turned = [];
  let dropAt = null;
  let dropSample = null;
  const note = (s) => {
    const t = +((Date.now() - turnStart) / 1000).toFixed(3);
    turned.push({ t, state: s.state, hdg: s.hdg, speed: s.speed, z: s.z });
    if (dropAt === null && !isWall(s)) {
      dropAt = t;
      dropSample = s;
    }
  };
  note(probed);

  let remainingPx = Math.round(120 / degPerPx);
  report.turnPx = remainingPx;
  for (let i = 0; i < 10 && remainingPx > 0 && dropAt === null; i += 1) {
    const px = Math.min(300, remainingPx);
    await move(stepSign * px, 1);
    await page.waitForTimeout(45);
    remainingPx -= px;
    const s = await read();
    hdg = s.hdg;
    note(s);
  }
  report.hdgAfterTurn = hdg;

  // If the dwell had not expired yet, keep the view turned until it does.
  for (let i = 0; i < 10 && dropAt === null; i += 1) {
    await page.waitForTimeout(50);
    note(await read());
  }
  report.dropAt = dropAt;
  report.dropHdg = dropSample ? dropSample.hdg : null;
  report.dropSpeed = dropSample ? dropSample.speed : null;
  // The rule itself fires at ~93 degrees (cosine -0.05); the HUD heading lags a
  // render frame, so 90 is "the view was genuinely behind the run" without
  // turning a one-frame sampling lag into a failure.
  report.viewBehind = dropSample ? Math.abs(headingDelta(beforeTurn.hdg, dropSample.hdg)) >= 90 : false;
  // A peel-off must not pay the time-out exit boost.
  report.speedKept = dropSample ? dropSample.speed <= beforeTurn.speed * 1.06 : false;
  report.turnedSamples = turned;

  // ---- E: stay put -> no silent re-attach -------------------------------
  const after = [];
  for (let i = 0; i < 6; i += 1) {
    await page.waitForTimeout(60);
    after.push((await read()).state);
  }
  report.noReattach = after.every((s) => !s.startsWith('WALL'));

  report.pass =
    report.forwardHeld === true &&
    report.idleHeld === true &&
    dropAt !== null &&
    dropAt <= 0.9 &&
    report.viewBehind === true &&
    report.speedKept === true &&
    report.noReattach === true;
  if (report.pass !== true) {
    report.reason =
      report.forwardHeld !== true
        ? 'the run did not hold while W was held'
        : report.idleHeld !== true
          ? 'the run dropped with no view change (not the camera rule)'
          : dropAt === null
            ? 'the run survived the turn'
            : dropAt > 0.9
              ? 'the run took too long to peel after the turn'
              : dropSample !== null && dropSample.state.startsWith('GROUND')
                ? `the run reached the wall end and landed at z ${dropSample.z} instead of peeling`
                : report.viewBehind !== true
                  ? 'dropped before the view was actually behind the run'
                  : report.speedKept !== true
                    ? 'the drop paid the time-out exit boost'
                    : 'the wall was re-attached after the drop';
  }
}

await page.keyboard.up('KeyW');
await page.keyboard.up('KeyD');
await page.keyboard.up('ShiftLeft');
console.log(JSON.stringify(report, null, 2));
await page.screenshot({ path: resolve(outDir, 'wallrun-look.png') }).catch(() => {});
await browser.close();
if (report.pass !== true) process.exitCode = 1;
