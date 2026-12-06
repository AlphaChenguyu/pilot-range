/**
 * Headless probe for the F1 game-master panel.
 *
 * Drives the panel the way a player does — F1 to open, then the hotkeys — and
 * checks the effects end to end through the HUD: the numbers the panel shows,
 * the damage a shot actually deals, the target readout when the enemy switch is
 * off, and that a GM respawn/zero-damage range behaves.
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
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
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
    const gm = root?.querySelector('[data-part="gm"]');
    const targetText = get('target-hp');
    const nums = (targetText.match(/\d+\.?\d*/g) ?? []).map(Number);
    return {
      hp: Number(get('hp')) || 0,
      ammo: Number(get('ammo')) || 0,
      pos: get('pos'),
      targetName: get('target-name'),
      targetHp: nums[0] ?? 0,
      targetMax: nums[1] ?? 0,
      targetOn: target?.classList.contains('on') ?? false,
      banner: get('banner'),
      gmOpen: gm?.classList.contains('on') ?? false,
      gmEnemies: get('gm-enemies'),
      gmAi: get('gm-enemy-ai'),
      gmPlayerDmg: Number(get('gm-player-dmg')) || 0,
      gmEnemyDmg: Number(get('gm-enemy-dmg')),
      gmEnemyHp: Number(get('gm-enemy-hp')) || 0,
    };
  });

/**
 * One shot. The rifle cycles every 96 ms, so the press has to be shorter than
 * that: a 150 ms hold fires twice and would double every damage figure here.
 */
async function shoot() {
  const before = await read();
  await page.mouse.down();
  await page.waitForTimeout(40);
  await page.mouse.up();
  await page.waitForTimeout(320);
  const after = await read();
  return { before, after, shots: Math.max(1, before.ammo - after.ammo) };
}

const key = async (code, times = 1) => {
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.press(code);
    await page.waitForTimeout(90);
  }
};

// Aim at DUMMY B's chest, same geometry as combat-probe.
const aimYawPx = Math.PI / 4 / SENS;
const aimPitchPx = 0.0846 / SENS;
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(450);

const out = { pass: false, pageErrors };
const checks = {};

const baseline = await read();
out.baseline = baseline;
checks.targetAcquired = baseline.targetOn && baseline.targetHp === 100 && baseline.targetMax === 100;

// ---- A: open the panel --------------------------------------------------
await key('F1');
const opened = await read();
out.opened = opened;
checks.panelOpens = opened.gmOpen;
checks.showsDefaults =
  opened.gmEnemies === 'ON' &&
  // Movement first: the AI ships off and only the panel wakes it.
  opened.gmAi === 'OFF' &&
  opened.gmPlayerDmg === 20 &&
  opened.gmEnemyDmg === 7 &&
  opened.gmEnemyHp === 100;

// ---- B: my damage 20 -> 30 ---------------------------------------------
await key('BracketRight', 2);
const dmgSet = await read();
out.damageSet = { panel: dmgSet.gmPlayerDmg, targetHp: dmgSet.targetHp };
checks.damagePanelSteps = dmgSet.gmPlayerDmg === 30;
const firstShot = await shoot();
out.afterShot = {
  shots: firstShot.shots,
  targetHp: firstShot.after.targetHp,
  damage: dmgSet.targetHp - firstShot.after.targetHp,
};
checks.singleShot = firstShot.shots === 1;
checks.damageApplies = dmgSet.targetHp - firstShot.after.targetHp === 30 * firstShot.shots;

// ---- C: enemy hp 100 -> 120 --------------------------------------------
await key('Equal', 2);
await page.waitForTimeout(200);
const hpSet = await read();
out.hpSet = { panel: hpSet.gmEnemyHp, targetHp: hpSet.targetHp, targetMax: hpSet.targetMax };
checks.enemyHpPanelSteps = hpSet.gmEnemyHp === 120;
checks.enemyHpApplies = hpSet.targetMax === 120 && hpSet.targetHp === 120;

// ---- D: enemies off hides the targets ----------------------------------
await key('Digit1');
await page.waitForTimeout(250);
const off = await read();
out.enemiesOff = { panel: off.gmEnemies, targetOn: off.targetOn };
checks.enemiesSwitchOff = off.gmEnemies === 'OFF';
checks.enemiesOffHidesTargets = !off.targetOn;

await key('Digit1');
await page.waitForTimeout(350);
const on = await read();
out.enemiesOn = { panel: on.gmEnemies, targetOn: on.targetOn, targetHp: on.targetHp };
checks.enemiesSwitchOn = on.gmEnemies === 'ON';
checks.enemiesOnRestores = on.targetOn && on.targetHp === 120;

// ---- D2: the AI switch is separate from the bodies ----------------------
// Bodies on + AI off is the shipped state: targets you can shoot, that do not
// shoot back.
await key('Digit4');
await page.waitForTimeout(250);
const aiOn = await read();
out.aiOn = { panel: aiOn.gmAi, targetOn: aiOn.targetOn };
checks.aiSwitchOn = aiOn.gmAi === 'ON';
checks.aiOnKeepsBodies = aiOn.targetOn;
await key('Digit4');
await page.waitForTimeout(250);
const aiOff = await read();
out.aiOff = { panel: aiOff.gmAi, targetOn: aiOff.targetOn };
checks.aiSwitchOff = aiOff.gmAi === 'OFF';
checks.aiOffKeepsBodies = aiOff.targetOn;

// ---- E: reset puts every knob back, damage included --------------------
await key('Digit0');
await page.waitForTimeout(300);
const reset = await read();
out.reset = {
  panel: [reset.gmPlayerDmg, reset.gmEnemyDmg, reset.gmEnemyHp],
  enemies: reset.gmEnemies,
  targetHp: reset.targetHp,
  targetMax: reset.targetMax,
};
checks.resetPanel = reset.gmPlayerDmg === 20 && reset.gmEnemyDmg === 7 && reset.gmEnemyHp === 100;
checks.resetEnemies = reset.gmEnemies === 'ON';
// Reset must also put the range back to sleep, or the panel would lie about
// its defaults.
checks.resetAi = reset.gmAi === 'OFF';
checks.resetHp = reset.targetMax === 100 && reset.targetHp === 100;

const resetShot = await shoot();
out.afterResetShot = {
  shots: resetShot.shots,
  targetHp: resetShot.after.targetHp,
  damage: reset.targetHp - resetShot.after.targetHp,
};
checks.resetDamageApplies = reset.targetHp - resetShot.after.targetHp === 20 * resetShot.shots;

// ---- F: AI on actually hurts, damage 0 makes it harmless ----------------
await key('Digit4');
await page.waitForTimeout(250);
const aiLive = await read();
out.aiLive = { panel: aiLive.gmAi };
checks.aiSwitchArms = aiLive.gmAi === 'ON';

// Stand in the open: a live range has to land rounds on a still pilot.
await page.waitForTimeout(3500);
const shotPilot = await read();
out.aiStanding = { hp: shotPilot.hp };
checks.aiFiresAtPilot = shotPilot.hp < 100;

await key('Digit2');
await page.waitForTimeout(300);
const respawned = await read();
out.respawned = { banner: respawned.banner, hp: respawned.hp };
checks.respawnBanner = respawned.banner.includes('RESPAWN');
checks.respawnFullHp = respawned.hp === 100;

await key('Comma', 7);
const zeroDmg = await read();
out.zeroDamagePanel = zeroDmg.gmEnemyDmg;
checks.enemyDamageZero = zeroDmg.gmEnemyDmg === 0;

// Stand in the open again for 3.5 s: with enemy damage 0 the bar must not move
// even though the AI is live and firing.
await page.waitForTimeout(3500);
const afterStanding = await read();
out.afterStanding = { hp: afterStanding.hp };
checks.zeroDamageHolds = afterStanding.hp === 100;

// ---- G: revive ---------------------------------------------------------
await key('Digit3');
const revived = await read();
out.revived = { banner: revived.banner };
checks.reviveBanner = revived.banner.includes('REVIVED');

// ---- H: hotkeys are gated by the panel ---------------------------------
await key('F1');
const closed = await read();
await key('Digit1'); // must do nothing while the panel is closed
await key('Digit4'); // AI must not flip either
await key('F1');
const reopened = await read();
out.gating = {
  closedPanel: closed.gmOpen,
  reopenedPanel: reopened.gmOpen,
  enemies: reopened.gmEnemies,
  ai: reopened.gmAi,
};
checks.panelCloses = !closed.gmOpen;
checks.hotkeysGated = reopened.gmEnemies === 'ON' && reopened.gmAi === 'ON';

await page.screenshot({ path: resolve(outDir, 'gm-panel.png') });
out.checks = checks;
out.pass = Object.values(checks).every(Boolean) && pageErrors.length === 0;
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'gm-probe.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
if (!out.pass) process.exitCode = 1;
await browser.close();
