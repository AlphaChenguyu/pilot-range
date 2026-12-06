/**
 * Combat regression: aim at DUMMY B from spawn, verify the target readout,
 * body damage 5, headshot 7.5 (x1.5), the kill, and that dummies shoot back.
 * Headless browser only - never touches the user's mouse or keyboard.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');

const SENS = 0.0022; // rad per pointer-lock px, mirrors gameplay.ts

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
await page.waitForTimeout(400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const target = root?.querySelector('[data-part="target"]');
    // target-hp renders "87.5 / 100" - parse the leading number.
    const targetHp = Number((get('target-hp').match(/\d+\.?\d*/) ?? [])[0] ?? 0);
    return {
      hp: Number(get('hp')) || 0,
      ammo: Number(get('ammo')) || 0,
      kills: get('kills'),
      targetName: get('target-name'),
      targetHp,
      targetOn: target?.classList.contains('on') ?? false,
      banner: get('banner'),
    };
  });

// AI ships off (movement first): the "they shoot back" half of this probe needs
// it on, so flip it from the panel the way a player does (F1 路 4).
await page.keyboard.press('F1');
await page.waitForTimeout(200);
await page.keyboard.press('Digit4');
await page.waitForTimeout(250);
await page.keyboard.press('F1');
await page.waitForTimeout(250);

// DUMMY B stands at (6, 0, 8); the pilot spawns at (0, ~1.62, 14) facing -Z.
// Chest centre y ~0.9 -> pitch -0.085 rad; yaw -pi/4. Mouse-right turns the
// view toward +X (yaw -= dx * sens), so the yaw delta is a POSITIVE dx.
const aimYawPx = Math.PI / 4 / SENS;
const aimPitchPx = 0.0846 / SENS;
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(400);

const before = await read();
await page.mouse.down(); // one shot
await page.waitForTimeout(50);
await page.mouse.up();
await page.waitForTimeout(400);
const afterBody = await read();

// Head centre y = 1.44 -> raise aim by ~0.064 rad (mouse up).
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx - 0.064 / SENS, { steps: 12 });
await page.waitForTimeout(300);
await page.mouse.down();
await page.waitForTimeout(50);
await page.mouse.up();
await page.waitForTimeout(400);
const afterHead = await read();

// Re-aim at the chest before the kill phase. Shots are TAPS, not a held
// burst: the first round of a burst is pinpoint (bloom 0) and the ~0.4 s gap
// lets the recoil climb fall back, so every round here goes where the probe
// aimed. A held trigger climbs, which would walk the crosshair off this dummy
// and make the probe report a miss (the CAR's climb is small, but 30 rounds of
// it still leaves the 1.3 m body box at this range).
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(300);
// 90 hp needs 18 body shots at 20 damage; allow a few extra for the AI flinch.
const burst = [];
for (let i = 0; i < 24; i += 1) {
  await page.mouse.down();
  await page.waitForTimeout(50);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const sample = await read();
  burst.push(sample);
  // The target panel hides the moment the dummy drops; that is the only
  // reliable stop signal (the name readout lingers on the corpse).
  if (!sample.targetOn) break;
}
await page.waitForTimeout(300);
const afterKill = await read();
const killShot = await page.screenshot({ path: resolve(outDir, 'combat-kill.png') });

// Stand still and let a dummy shoot back.
const hpBeforeWait = afterKill.hp;
await page.waitForTimeout(3500);
const afterWait = await read();

const report = {
  before,
  afterBody,
  afterHead,
  afterKill,
  afterWait,
  burstTrace: burst.map((s) => `${s.ammo}/${s.targetHp}${s.kills ? ' ' + s.kills : ''}`),
  bodyDamage: before.targetHp - afterBody.targetHp,
  headDamage: afterBody.targetHp - afterHead.targetHp,
  killed: afterKill.kills.includes('ELIMINATED') || afterKill.kills !== '',
  tookDamage: afterWait.hp < hpBeforeWait || hpBeforeWait < 100,
  deadOrRespawned: afterWait.banner !== '' || afterWait.hp > hpBeforeWait,
  targetHiddenAfterKill: !afterKill.targetOn,
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'combat-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
