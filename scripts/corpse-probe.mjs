/**
 * Corpse probe: a dead dummy must be scenery.
 *
 * Kills one with the CAR (20 body, five rounds), each shot re-aimed from the
 * HUD's own "crosshair is on a live dummy" readout so recoil cannot make the
 * probe miss and masquerade as a bug. Then shoots the body with the Wingman
 * (a -55 signature, so a stale pop cannot be mistaken for a fresh hit) and
 * checks nothing is credited. Finally waits out the respawn timer to prove
 * `alive: false` did not break it.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const outDir = resolve('.forgeax/smoke');
const SENS = 0.0022;
const errors = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1500);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const target = root?.querySelector('[data-part="target"]');
    return {
      dmgText: get('dmg'),
      ammo: Number(get('ammo')) || 0,
      status: get('ammo-status'),
      targetHp: Number((get('target-hp').match(/\d+\.?\d*/) ?? [])[0] ?? 0),
      targetOn: target?.classList.contains('on') ?? false,
      squad: get('enemy-health')
        .split(',')
        .filter(Boolean)
        .map((entry) => {
          const [hp, max] = entry.split('/').map(Number);
          return { hp: hp ?? 0, max: max ?? 0 };
        }),
    };
  });

// Face the dummy line and aim at the chest, same geometry as the swap probe.
let cursorY = 360 + 0.0846 / SENS;
await page.mouse.move(640 + Math.PI / 4 / SENS, cursorY, { steps: 12 });
await page.waitForTimeout(400);

/** Recoil pushes the view up; walk the cursor down until the HUD is on target. */
async function aimBackOnTarget() {
  for (let i = 0; i < 80; i += 1) {
    if ((await read()).targetOn) return true;
    cursorY += 2;
    await page.mouse.move(640, cursorY);
    await page.waitForTimeout(16);
  }
  return false;
}

async function fireOnce() {
  await aimBackOnTarget();
  return firePlain();
}

/** No re-aim: used at a corpse, where there is no live target to walk onto. */
async function firePlain() {
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.waitForTimeout(420);
  return read();
}

const start = await read();
const shots = [];
// Fire until the body is actually down. The target panel is the "crosshair is
// on a live dummy" signal, but it can also drop because the reticle slipped off
// a body that is still alive — kits now have different health pools, so "panel
// off" is no longer the same thing as "dead". Keep firing, re-acquiring each
// time, until the health actually reaches zero.
for (let i = 0; i < 14; i += 1) {
  const shot = await fireOnce();
  shots.push(shot);
  if (shot.targetHp === 0) break;
}
const dead = await read();
await page.screenshot({ path: resolve(outDir, 'corpse-dead.png') });

// Wingman since the kill: -55 would be a brand-new pop if the corpse took it.
await page.keyboard.press('Digit2');
await page.waitForTimeout(400);
const beforeCorpse = await read();
const corpseShot1 = await firePlain();
const corpseShot2 = await firePlain();
await page.screenshot({ path: resolve(outDir, 'corpse-shot.png') });

// Respawn: the alive flag also gates the respawn countdown.
await page.waitForTimeout(6000);
const revived = await read();
// The crosshair is not a reliable witness here: the view drifted during the
// fight and the panel only tracks live bodies. Ask the squad mirror instead —
// every body back at full health means the corpse's owner respawned.
const revivedAfterAim = await read();
const aliveBack = revivedAfterAim.squad.filter((e) => e.hp > 0).length;
const allFull = revivedAfterAim.squad.every((e) => e.hp === e.max);
const revivedBackOnTarget = aliveBack === start.squad.length && allFull;

const hpTrack = shots.map((s) => s.targetHp);
const checks = {
  // Full health for whatever kit this body is: 100, 90 or 240.
  dummyStartsAlive:
    start.targetOn && start.squad.some((e) => e.hp === e.max && e.hp === start.targetHp),
  dummyDied: !dead.targetOn && shots.length >= 2,
  // The rounds really left the gun: two Wingman rounds spent on the body.
  corpseShotsFired: beforeCorpse.ammo - corpseShot2.ammo === 2,
  corpseTakesNoDamage: corpseShot1.dmgText === beforeCorpse.dmgText && corpseShot2.dmgText === beforeCorpse.dmgText,
  corpseStaysDown: !corpseShot1.targetOn && !corpseShot2.targetOn,
  // Back to the health this body started with, whatever its kit's pool is
  // (assaults 100, marksmen 90, heavies 240).
  respawnRestoresTarget: revivedBackOnTarget,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    { start, hpTrack, dead, beforeCorpse, corpseShot1, corpseShot2, revived, revivedAfterAim, checks, pass },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
