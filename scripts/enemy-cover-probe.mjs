/**
 * No-line-of-sight probe: "if they cannot see me, they cannot shoot me".
 *
 * The complaint this exists for is the classic cover bug: duck behind a wall,
 * still eat a burst. Two things made that possible — the AI kept firing at a
 * remembered position for 1.2 s after losing sight, and perception traced from
 * the rifle muzzle, which a dummy standing flush against a wall buries inside
 * the wall (a ray that starts inside a box reports nothing in its way).
 *
 * The invariant is stated in the HUD's own terms: the enemy-state mirror
 * carries a per-dummy line-of-sight flag, so every sample says whether anybody
 * could actually see the pilot. Whenever *nobody* could, the pilot's health
 * must not change — damage is hitscan and instant, so a burst that happened
 * would already be in the number.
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
    return {
      enemies,
      hp: Number(get('hp')) || 0,
      posText: get('pos'),
    };
  });

const wakeAi = async () => {
  await page.keyboard.press('F1');
  await page.waitForTimeout(280);
  await page.keyboard.press('Digit4');
  await page.waitForTimeout(280);
  await page.keyboard.press('F1');
};

const before = await read();
await wakeAi();
await page.waitForTimeout(900);

// ---- 1. control: in the open they see and shoot --------------------------
const openSamples = [];
for (let i = 0; i < 10; i += 1) {
  await page.waitForTimeout(200);
  openSamples.push(await read());
}
const sawMe = openSamples.some((s) => s.enemies.some((e) => e.sees));
const shotMe = openSamples[openSamples.length - 1].hp < before.hp;

// ---- 2. break line of sight ---------------------------------------------
// Everything spawns east of the west straight wall (x = +-10, z -9..13), so
// the pilot strafes west past x = -11.5 and then a few metres south, which puts
// the wall solidly between the squad and the camera instead of just clipping
// the wall's end.
await page.keyboard.down('KeyA');
for (let i = 0; i < 60; i += 1) {
  await page.waitForTimeout(100);
  const s = await read();
  const x = Number((s.posText.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? 0);
  if (x < -11.6) break;
}
await page.keyboard.up('KeyA');
await page.keyboard.down('KeyW');
await page.waitForTimeout(700);
await page.keyboard.up('KeyW');
await page.waitForTimeout(500);
await page.screenshot({ path: resolve(outDir, 'los-behind-cover.png') });

// Let the 1.2 s engage memory expire, then watch a window.
const hidden = [];
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(150);
  hidden.push(await read());
}
await page.screenshot({ path: resolve(outDir, 'los-hidden.png') });

const blindWindows = hidden.filter((s) => !s.enemies.some((e) => e.sees));
// Compare *adjacent samples on the full timeline*, not on the filtered list:
// collapsing the non-blind samples glued unrelated frames together and charged
// damage taken while visible to the blind window. The invariant is narrower and
// stronger — two consecutive samples with nobody seeing the pilot cannot show a
// health delta.
const hpDropsWhileBlind = [];
for (let i = 1; i < hidden.length; i += 1) {
  const prev = hidden[i - 1];
  const cur = hidden[i];
  const prevBlind = !prev.enemies.some((e) => e.sees);
  const curBlind = !cur.enemies.some((e) => e.sees);
  if (prevBlind && curBlind && cur.hp !== prev.hp) {
    hpDropsWhileBlind.push({ from: prev.hp, to: cur.hp });
  }
}

const checks = {
  squadSeesInTheOpen: sawMe,
  squadShootsInTheOpen: shotMe,
  coverCreatesBlindWindows: blindWindows.length >= 5,
  noDamageWhileBlind: hpDropsWhileBlind.length === 0,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    {
      checks,
      pass,
      openHp: openSamples.map((s) => s.hp),
      hiddenHp: hidden.map((s) => s.hp),
      blindWindows: blindWindows.length,
      hiddenSees: hidden.map((s) => s.enemies.map((e) => (e.sees ? '1' : '0')).join('')),
      hpDropsWhileBlind,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
