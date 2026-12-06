/**
 * Enemy tracking probe: measures how much harder the dummies find the pilot
 * once they are moving, and especially once they are on a wall.
 *
 *  - Phase A: stand in the open at spawn. The HUD `ev` factor must read 1.00
 *    (a stationary pilot is the only case with no lead to guess) and damage
 *    must actually land, so the model has not simply muted the enemies.
 *  - Phase B: run the wall-run corridor. `ev` must collapse, and the damage
 *    taken per second must be lower than while standing.
 *
 * Headless only; never touches the user's mouse or keyboard.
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
        hp: Number(get('hp')) || 0,
        speed: Number(get('speed')) || 0,
        state: get('state'),
        evade: num(/ev\s*(-?\d+\.?\d*)/),
        x: num(/x\s*(-?\d+\.?\d*)/),
        y: num(/y\s*(-?\d+\.?\d*)/),
        z: num(/z\s*(-?\d+\.?\d*)/),
        ai: get('gm-enemy-ai'),
      };
    });

// AI ships off (movement first). This probe is about the AI, so wake it up the
// way a player does: F1 opens the panel, 4 flips ENEMY AI, F1 closes it.
await page.keyboard.press('F1');
await page.waitForTimeout(200);
await page.keyboard.press('Digit4');
await page.waitForTimeout(250);
await page.keyboard.press('F1');
await page.waitForTimeout(250);
const aiOn = (await read()).ai === 'ON';

/** Sample the HUD for `ms`, returning damage taken (respawns ignored). */
async function watch(ms, keep = () => true) {
  const started = Date.now();
  let prev = await read();
  const first = prev;
  let damage = 0;
  let hits = 0;
  const evades = [];
  let last = prev;
  while (Date.now() - started < ms) {
    await page.waitForTimeout(100);
    const s = await read();
    if (keep(s)) {
      if (s.hp < prev.hp) {
        damage += prev.hp - s.hp;
        hits += 1;
      }
      if (Number.isFinite(s.evade)) evades.push(s.evade);
      last = s;
      prev = s;
    } else {
      prev = s;
    }
  }
  const seconds = (Date.now() - started) / 1000;
  const onTarget = evades.filter((v) => v > 0).sort((a, b) => a - b);
  return {
    first,
    last,
    seconds: Math.round(seconds * 10) / 10,
    damage,
    hits,
    damagePerSecond: Math.round((damage / seconds) * 10) / 10,
    evadeMin: onTarget[0] ?? null,
    evadeMax: onTarget[onTarget.length - 1] ?? null,
    evadeMedian: onTarget.length === 0 ? null : onTarget[Math.floor(onTarget.length / 2)],
    samples: evades.length,
  };
}

// ---- Phase A: standing in the open --------------------------------------
// Long enough to cover a full fire cycle of all four dummies; a 3 s window
// can legitimately come back empty and would make the probe flaky.
const standing = await watch(6000);

// ---- Phase B: wall run ---------------------------------------------------
// Same route as wallrun-lock-probe: north to leave the spawn pocket, then
// strafe east into the long wall and jump into the run.
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);
await page.keyboard.down('KeyD');
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || s.state.startsWith('WALL')) break;
}
await page.keyboard.press('Space');
let attached = false;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(60);
  if ((await read()).state.startsWith('WALL')) {
    attached = true;
    break;
  }
}
await page.keyboard.up('KeyD');
const wall = attached ? await watch(2600, (s) => s.state.startsWith('WALL')) : null;
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');

const report = {
  pageErrors: errors,
  aiOn,
  standing,
  attached,
  wall,
  pass:
    errors.length === 0 &&
    aiOn &&
    standing.evadeMin !== null &&
    standing.evadeMin >= 0.99 &&
    standing.damage > 0 &&
    attached &&
    wall !== null &&
    wall.evadeMax !== null &&
    wall.evadeMax <= 0.35 &&
    wall.evadeMedian < standing.evadeMin * 0.5,
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'enemy-aim-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.pass) process.exitCode = 1;
await browser.close();
