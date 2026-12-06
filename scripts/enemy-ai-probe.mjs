/**
 * Enemy AI probe: wake the dummies (F1 · 4) and stand still in the open.
 *
 * Before the shared-weapon refactor a dummy "hit" was a dice roll; now it is a
 * real ray against the pilot's capsule, so the honest end-to-end test is
 * "does a stationary pilot in the open eventually die of gunfire?" It also
 * proves the burst cadence and the perception states actually pull the trigger.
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
// Fixed sleeps were the flaky part: on a cold build the engine is still
// compiling shaders at 7 s, the click lands on the loading screen, and every
// key press then goes nowhere. Wait for the first FPS sample instead.
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(2000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const hurt = root?.querySelector('[data-part="hurt"]');
    return {
      banner: get('banner'),
      hurtOn: hurt?.classList.contains('on') ?? false,
      gmOpen: root?.querySelector('[data-part="gm"]')?.classList.contains('on') ?? false,
    };
  });

// Wake the AI: F1 opens the game-master panel, 4 toggles "enemy ai", F1 closes.
await page.keyboard.press('F1');
await page.waitForTimeout(300);
const panel = await read();
await page.keyboard.press('Digit4');
await page.waitForTimeout(300);
await page.keyboard.press('F1');
await page.waitForTimeout(300);

// Stand still and let them shoot. 30 s is generous: four dummies, bursts of
// three, and the player has 100 hp.
let hurtSeen = false;
let died = false;
let seconds = 0;
for (let i = 0; i < 60; i += 1) {
  await page.waitForTimeout(500);
  seconds += 0.5;
  const s = await read();
  if (s.hurtOn) hurtSeen = true;
  if (s.banner.includes('KIA')) {
    died = true;
    break;
  }
  if (i === 4) await page.screenshot({ path: resolve(outDir, 'enemy-ai-fight.png') });
}

const checks = {
  gmPanelOpens: panel.gmOpen,
  playerTookFire: hurtSeen,
  playerEventuallyDown: died,
  noPageErrors: errors.length === 0,
};
const pass = Object.values(checks).every(Boolean);
console.log(JSON.stringify({ checks, pass, secondsToDown: seconds, errors }, null, 2));
await browser.close();
process.exit(pass ? 0 : 1);
