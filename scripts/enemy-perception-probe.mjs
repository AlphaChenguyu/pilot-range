/**
 * Perception probe: view cone, sight range, hearing.
 *
 * Two phases, because the second one needs the pilot behind a grunt and nobody
 * shooting during the walk:
 *
 *   phase 1 (control) — at spawn every dummy is authored facing the pilot, so
 *            the squad must react. If it does not, the AI is broken and phase 2
 *            proves nothing.
 *   phase 2 — reload (fresh spawns, AI off by default), walk past dummy D until
 *            it is 7 m behind, then wake the squad.
 *
 * The cone is checked against the body's *actual facing*, not against an
 * assumption about where it is looking: a dummy that patrols turns as it walks,
 * so "the pilot is behind it" is only true for some samples. Whenever D's
 * facing is more than 100 degrees away from the pilot it must not be engaging;
 * that is a claim the cone can be held to regardless of patrol luck.
 *
 * Hearing is checked with one shot: a noise makes D leave idle within a second.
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
        const [state, yaw] = entry.split('@');
        return { state: state ?? '', yaw: Number(yaw) || 0 };
      });
    return {
      enemies,
      states: enemies.map((e) => e.state),
      blips,
      hdg: Number(get('hdg')) || 0,
      hp: Number(get('hp')) || 0,
    };
  });

const wakeAi = async () => {
  await page.keyboard.press('F1');
  await page.waitForTimeout(280);
  await page.keyboard.press('Digit4');
  await page.waitForTimeout(280);
  await page.keyboard.press('F1');
};

/**
 * Angle, in degrees, between dummy D's facing and the direction to the pilot.
 * The blip is pilot-local (r = right, f = ahead), so the pilot seen from D is
 * the negative of it, turned back into world space with the pilot's heading.
 */
const angleToPilot = (sample, index) => {
  const d = sample.blips[index];
  if (!d || !sample.enemies[index]) return null;
  const h = sample.hdg * DEG;
  const c = Math.cos(h);
  const s = Math.sin(h);
  // Pilot → D in the player frame is (r, f); flip it for D → pilot, then undo
  // the player's rotation to get world XZ.
  const dx = -d.r * c + d.f * s;
  const dz = d.r * s + d.f * c;
  const worldYaw = Math.atan2(-dx, -dz); // engine: forward is -Z
  const dYaw = sample.enemies[index].yaw * DEG;
  let delta = ((worldYaw - dYaw) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
  return Math.abs(delta) / DEG;
};

// ---- phase 1: control -----------------------------------------------------
await wakeAi();
await page.waitForTimeout(900);
const control = await read();
const frontSeen = control.states.some((s) => s === 'engage' || s === 'alert');
await page.screenshot({ path: resolve(outDir, 'perception-front.png') });

// ---- phase 2: reload, walk behind D, wake the squad ----------------------
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

await page.keyboard.down('KeyW');
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(150);
  const s = await read();
  const d = s.blips[3];
  if (d && d.f < -7) break;
}
await page.keyboard.up('KeyW');
await page.waitForTimeout(300);
const behind = await read();
await page.screenshot({ path: resolve(outDir, 'perception-behind.png') });

await wakeAi();

const timeline = [];
for (let i = 0; i < 10; i += 1) {
  await page.waitForTimeout(220);
  timeline.push(await read());
}

// ---- hearing: one shot ---------------------------------------------------
await page.mouse.down();
await page.waitForTimeout(60);
await page.mouse.up();
const afterShot = [];
for (let i = 0; i < 6; i += 1) {
  await page.waitForTimeout(180);
  afterShot.push(await read());
}
await page.screenshot({ path: resolve(outDir, 'perception-heard.png') });

const behindF = behind.blips[3] ? behind.blips[3].f : 0;
// Only samples where D is genuinely turned away can be used as evidence.
const awaySamples = timeline
  .map((s) => ({ s, a: angleToPilot(s, 3) }))
  .filter((x) => x.a !== null && x.a > 100);
const coneViolations = awaySamples.filter((x) => x.s.enemies[3]?.state === 'engage').length;
const shotStates = afterShot.map((s) => s.states[3] ?? '').filter(Boolean);

const checks = {
  // Control: facing the pilot on spawn, the squad reacts.
  squadReactsWhenFacing: frontSeen,
  walkedBehindTarget: behindF < -5,
  // Enough samples where the cone excludes the pilot to be meaningful at all.
  hadBlindSamples: awaySamples.length >= 3,
  // Cone: turned away means not engaging, ever.
  coneBlocksRearSight: coneViolations === 0,
  // Hearing: a shot makes the blind grunt leave idle within a second.
  shotLeavesIdle: shotStates.some((s) => s !== 'idle'),
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    {
      checks,
      pass,
      behindF,
      controlStates: control.states,
      blindSampleAngles: awaySamples.map((x) => Math.round(x.a)),
      blindSampleStates: awaySamples.map((x) => x.s.enemies[3]?.state),
      coneViolations,
      dStatesAfterShot: shotStates,
      squadStates: timeline.map((s) => s.states.join('|')),
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
