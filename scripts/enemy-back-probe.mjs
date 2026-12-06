/**
 * Back-stab probe: stand behind a grunt, THEN switch its AI on.
 *
 * This is the exact situation that read as "they turn around and stare at me":
 * every body is authored facing the pilot's spawn, so the pilot walks past one,
 * ends up behind it, and flips the AI switch. Before the fix the grunt picked a
 * random patrol bearing on the very first frame and walked off, turning at the
 * full tracking rate (315°/s) as it went — a 180° about-face in half a second,
 * which looks exactly like it has eyes in the back of its head.
 *
 * What must hold now:
 *   1. a wake beat — no facing change for the first ~1 s after the switch;
 *   2. no snap turns ever — a patrolling body turns at a stroll;
 *   3. while the body's facing excludes the pilot, it never reports seeing him.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const DEG = Math.PI / 180;
const outDir = resolve('.forgeax/smoke');
const errors = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const blips = get('blips')
      .split(';')
      .filter(Boolean)
      .map((pair) => {
        const [r, f] = pair.split(',').map(Number);
        return { r, f };
      });
    const enemies = get('enemy-states')
      .split(',')
      .filter(Boolean)
      .map((entry) => {
        const [state, yaw, sees] = entry.split('@');
        return { state: state ?? '', yaw: Number(yaw) || 0, sees: sees === '1' };
      });
    return { enemies, blips, hdg: Number(get('hdg')) || 0, hp: Number(get('hp')) || 0 };
  });

const wakeAi = async () => {
  await page.keyboard.press('F1');
  await page.waitForTimeout(280);
  await page.keyboard.press('Digit4');
  await page.waitForTimeout(280);
  await page.keyboard.press('F1');
};

/** Angle between dummy D's facing and the direction to the pilot, degrees. */
const angleToPilot = (sample, index) => {
  const d = sample.blips[index];
  if (!d || !sample.enemies[index]) return null;
  const h = sample.hdg * DEG;
  const c = Math.cos(h);
  const s = Math.sin(h);
  const dx = -d.r * c + d.f * s;
  const dz = d.r * s + d.f * c;
  const worldYaw = Math.atan2(-dx, -dz);
  let delta = ((worldYaw - sample.enemies[index].yaw * DEG) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
  return Math.abs(delta) / DEG;
};

// ---- walk past the near grunt, then stop behind it -----------------------
await page.keyboard.down('KeyW');
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(150);
  const s = await read();
  const d = s.blips[3];
  if (d && d.f < -7) break;
}
await page.keyboard.up('KeyW');
await page.waitForTimeout(400);
// Read the state while the pilot is still facing down the corridor; the body
// is behind the camera here, so the screenshot is only a position record. The
// proof lives in the yaw / sees tracks below.
const behind = await read();
await page.screenshot({ path: resolve(outDir, 'back-before-ai.png') });

// ---- switch AI on while standing at its back ----------------------------
const beforeYaw = behind.enemies[3] ? behind.enemies[3].yaw : 0;
await wakeAi();

const timeline = [];
for (let i = 0; i < 26; i += 1) {
  await page.waitForTimeout(160);
  timeline.push({ ...(await read()), t: (i + 1) * 0.16 });
}

// ---- checks --------------------------------------------------------------
const yawAt = (s) => (s.enemies[3] ? s.enemies[3].yaw : beforeYaw);
// yaw is reported in whole degrees, so wrap-aware absolute difference.
const yawGap = (a, b) => {
  const d = ((a - b) % 360 + 540) % 360 - 180;
  return Math.abs(d);
};
const wakeWindow = timeline.filter((s) => s.t <= 1.0);
const wakeDrift = wakeWindow.reduce((acc, s) => Math.max(acc, yawGap(yawAt(s), beforeYaw)), 0);

let worstStep = 0;
let prev = beforeYaw;
const steps = [];
for (const s of timeline) {
  const gap = yawGap(yawAt(s), prev);
  steps.push(Math.round(gap));
  worstStep = Math.max(worstStep, gap);
  prev = yawAt(s);
}

const awaySamples = timeline
  .map((s) => ({ s, a: angleToPilot(s, 3) }))
  .filter((x) => x.a !== null && x.a > 100);
const sawWhileTurnedAway = awaySamples.filter((x) => x.s.enemies[3]?.sees).length;
const engagedAtAll = timeline.some((s) => s.enemies[3]?.state === 'engage');

const checks = {
  walkedBehindTarget: behind.blips[3] !== undefined && behind.blips[3].f < -5,
  // 1. the squad stands for a beat after the switch
  wakesWithoutTurning: wakeDrift <= 8,
  // 2. no about-face: 160 ms samples, a stroll turn is ~10°, a 315°/s snap ~50°
  noSnapTurns: worstStep <= 32,
  // 3. a body facing away does not see, so it cannot engage
  neverSeesWhileTurnedAway: sawWhileTurnedAway === 0,
  neverEngagesFromBehind: !engagedAtAll,
  noPageErrors: errors.length === 0,
};

const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    {
      checks,
      pass,
      behindF: behind.blips[3]?.f ?? null,
      wakeDriftDeg: wakeDrift,
      worstStepDeg: worstStep,
      steps,
      yawTrack: timeline.map((s) => yawAt(s)),
      states: timeline.map((s) => s.enemies[3]?.state ?? ''),
      seesFlags: timeline.map((s) => s.enemies[3]?.sees ?? false),
      blindSampleAngles: awaySamples.map((x) => Math.round(x.a)),
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
