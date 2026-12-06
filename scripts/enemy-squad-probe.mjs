/**
 * Squad probe: threat profiles, squad comms, footstep hearing.
 *
 * Three claims, each in its own phase because they interfere with each other:
 *
 *   A. kits — the range fields three different bodies, not four clones. Read
 *      from the hidden `enemy-kits` mirror: two assaults, one marksman, one
 *      heavy, and a heavy that soaks 2.4x the GM base.
 *   B. comms — a grunt that sees the pilot tells the squad. Dummy C sits behind
 *      the east wall and cannot see the pilot at spawn; the only way it leaves
 *      `idle` within a couple of seconds is a call from a squadmate that can.
 *   C. footsteps — sprinting behind a grunt wakes it. The pilot walks up behind
 *      D with the AI off (so no noise is recorded), wakes the squad, then takes
 *      one side-step: D cannot see him, so any reaction is hearing.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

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
    const enemies = get('enemy-states')
      .split(',')
      .filter(Boolean)
      .map((entry) => {
        const [state, yaw, sees] = entry.split('@');
        return { state: state ?? '', yaw: Number(yaw) || 0, sees: sees === '1' };
      });
    const kits = get('enemy-kits')
      .split(',')
      .filter(Boolean)
      .map((entry) => {
        const [archetype, hp] = entry.split(':');
        return { archetype: archetype ?? '', hp: Number(hp) || 0 };
      });
    const blips = get('blips')
      .split(';')
      .filter(Boolean)
      .map((pair) => {
        const [r, f] = pair.split(',').map(Number);
        return { r, f };
      });
    return { enemies, kits, blips, hp: Number(get('hp')) || 0 };
  });

const wakeAi = async () => {
  await page.keyboard.press('F1');
  await page.waitForTimeout(280);
  await page.keyboard.press('Digit4');
  await page.waitForTimeout(280);
  await page.keyboard.press('F1');
};

// ===== phase A: kits ======================================================
const boot = await read();
const kitNames = boot.kits.map((k) => k.archetype);
const kitHp = Object.fromEntries(boot.kits.map((k) => [k.archetype, k.hp]));

// ===== phase B: squad comms ==============================================
await wakeAi();
const comms = [];
for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(200);
  comms.push(await read());
}
await page.screenshot({ path: resolve(outDir, 'squad-comms.png') });
const cStates = comms.map((s) => s.enemies[2]?.state ?? '');
// C is the one behind the east wall: it never sees the pilot here.
const cSees = comms.some((s) => s.enemies[2]?.sees);
const cWoke = cStates.some((s) => s !== 'idle');

// ===== phase C: footsteps ================================================
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

// Walk past D with the AI off: nothing is listening yet, so the approach is
// silent no matter how fast the pilot runs.
await page.keyboard.down('KeyW');
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(150);
  const s = await read();
  if (s.blips[3] && s.blips[3].f < -7) break;
}
await page.keyboard.up('KeyW');
await page.waitForTimeout(350);
const behind = await read();

await wakeAi();
await page.waitForTimeout(2600);
const beforeStep = await read();

// One second of strafing at ground speed: the footsteps carry ~9 m to D, which
// still has its back to the pilot.
await page.keyboard.down('KeyA');
await page.waitForTimeout(700);
await page.keyboard.up('KeyA');

const steps = [];
for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(180);
  steps.push(await read());
}
await page.screenshot({ path: resolve(outDir, 'squad-footsteps.png') });

const dStates = steps.map((s) => s.enemies[3]?.state ?? '');
const dSees = steps.some((s) => s.enemies[3]?.sees);
const dWoke = dStates.some((s) => s !== 'idle');
/**
 * The frame it reacts on is the evidence: it must leave idle while still blind.
 * Later samples may legitimately show `sees` — it turned, walked over and found
 * the pilot, which is the correct outcome of hearing something.
 */
const firstAwake = dStates.findIndex((s) => s !== 'idle');
const wokeBlind = firstAwake >= 0 && steps[firstAwake].enemies[3]?.sees !== true;

// ===== checks ============================================================
const checks = {
  // A. kits
  threeProfiles: new Set(kitNames).size === 3,
  twoAssaults: kitNames.filter((n) => n === 'assault').length === 2,
  oneMarksman: kitNames.filter((n) => n === 'marksman').length === 1,
  oneHeavy: kitNames.filter((n) => n === 'heavy').length === 1,
  heavySoaksMore: (kitHp.heavy ?? 0) === 240 && (kitHp.assault ?? 0) === 100,
  marksmanIsLighter: (kitHp.marksman ?? 0) === 90,
  // B. comms: a blind squadmate is told
  blindMateTold: cWoke && !cSees,
  // C. footsteps: a blind grunt behind the pilot hears the boots
  walkedBehindTarget: behind.blips[3] !== undefined && behind.blips[3].f < -5,
  silentBeforeStep: beforeStep.enemies[3]?.state === 'idle',
  footstepsWake: dWoke && wokeBlind,
  noPageErrors: errors.length === 0,
};

const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    {
      checks,
      pass,
      kits: boot.kits,
      cStates,
      cWoke,
      cSees,
      behindF: behind.blips[3]?.f ?? null,
      dStatesBefore: beforeStep.enemies[3]?.state,
      dStates,
      dSees,
      firstAwake,
      wokeBlind,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
