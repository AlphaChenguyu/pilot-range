/**
 * Frag self-damage probe.
 *
 * A thrown frag must hurt the pilot who threw it. Two halves, in that order:
 *   1. a level throw down the range lands ~20 m away — no damage at all;
 *   2. a throw aimed at your own feet detonates inside the blast radius and
 *      costs a large chunk of health (the epicentre is lethal by design).
 * The first half is what keeps "self-damage" from being implemented as "every
 * throw hurts", which would be just as wrong in the other direction.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const SENS = 0.0022; // rad per pointer-lock px, mirrors gameplay.ts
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
    const hurt = root?.querySelector('[data-part="hurt"]');
    return {
      hp: Number(get('hp')) || 0,
      banner: get('banner'),
      hurtOn: hurt?.classList.contains('on') ?? false,
    };
  });

const throwFrag = async () => {
  await page.keyboard.down('KeyG');
  await page.waitForTimeout(140);
  await page.keyboard.up('KeyG');
};

/** Poll until `ms` elapsed, remembering whether the hurt vignette ever lit. */
const watch = async (ms) => {
  let hurtSeen = false;
  let last = await read();
  const steps = Math.round(ms / 250);
  for (let i = 0; i < steps; i += 1) {
    await page.waitForTimeout(250);
    last = await read();
    if (last.hurtOn) hurtSeen = true;
  }
  return { ...last, hurtSeen };
};

// ---- 1. a level throw flies away and must not touch you ---------------------
const start = await read();
await throwFrag();
const afterFar = await watch(3200);
await page.screenshot({ path: resolve(outDir, 'frag-self-far.png') });

// ---- 2. the same throw aimed at your feet -----------------------------------
// Pitch is clamped near straight down; 1.45 rad over 12 synthetic moves is well
// inside that and puts the landing point within a couple of metres.
for (let i = 0; i < 12; i += 1) {
  await page.mouse.move(640, 360 + 55 * (i + 1), { steps: 4 });
  await page.waitForTimeout(40);
}
await page.waitForTimeout(300);
await throwFrag();
const afterNear = await watch(3400);
await page.screenshot({ path: resolve(outDir, 'frag-self-near.png') });

const checks = {
  startsFullHealth: start.hp === 100,
  farThrowCostsNothing: afterFar.hp === start.hp && !afterFar.hurtSeen,
  ownBlastDamagesPilot: afterNear.hp < start.hp - 30 || afterNear.banner.includes('KIA'),
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(JSON.stringify({ start, afterFar, afterNear, checks, pass, errors }, null, 2));
await browser.close();
process.exit(pass ? 0 : 1);
