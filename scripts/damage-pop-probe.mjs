/**
 * Damage-number regression: aim at DUMMY B, fire one body shot and one head
 * shot, and read the transient popups out of the HUD shadow root.
 *
 * Checks: the number matches the GM damage, it lands near the crosshair (the
 * hit point is what the crosshair is on), the headshot variant is the `.head`
 * one, and the nodes are reaped instead of piling up.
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
    const layer = root?.querySelector('[data-part="pops"]');
    const pops = [...(layer?.children ?? [])].map((el) => {
      const label = el.querySelector('span');
      const style = el.getAttribute('style') ?? '';
      return {
        text: label?.textContent ?? '',
        head: el.classList.contains('head'),
        left: el.style.left,
        top: el.style.top,
        dx: label?.style.getPropertyValue('--pop-dx') ?? '',
        dy: label?.style.getPropertyValue('--pop-dy') ?? '',
        inline: style,
      };
    });
    const target = root?.querySelector('[data-part="target"]');
    return {
      pops,
      popCount: pops.length,
      dmgProbe: get('dmg'),
      targetOn: target?.classList.contains('on') ?? false,
      targetHp: Number((get('target-hp').match(/\d+\.?\d*/) ?? [])[0] ?? 0),
      gmDamage: Number(get('gm-player-dmg')) || 0,
    };
  });

// DUMMY B stands at (6, 0, 8); the pilot spawns at (0, ~1.62, 14) facing -Z.
const aimYawPx = Math.PI / 4 / SENS;
const aimPitchPx = 0.0846 / SENS;

await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(400);

const before = await read();
const gmDamage = before.gmDamage;

await page.mouse.down(); // one body shot
await page.waitForTimeout(50);
await page.mouse.up();
await page.waitForTimeout(140);
const bodyShot = await read();
const bodyShotPng = await page.screenshot({ path: resolve(outDir, 'damage-pop-body.png') });

// Let the popup expire before the next shot so the counts stay attributable.
await page.waitForTimeout(1200);
const afterBodyExpired = await read();

// Head centre y = 1.44 -> raise aim by ~0.064 rad (mouse up).
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx - 0.064 / SENS, { steps: 12 });
await page.waitForTimeout(300);
await page.mouse.down();
await page.waitForTimeout(50);
await page.mouse.up();
await page.waitForTimeout(140);
const headShot = await read();
const headShotPng = await page.screenshot({ path: resolve(outDir, 'damage-pop-head.png') });

// A held burst: the numbers must stack, not replace each other, and the layer
// must stay bounded. Re-aim at the chest first - the head box is small enough
// that the bloom of round 3+ can walk off it at this range.
await page.waitForTimeout(1100);
// Revive the dummies (F1 then 3) so the burst has a full-health body to stack on.
await page.keyboard.press('F1');
await page.waitForTimeout(200);
await page.keyboard.press('Digit3');
await page.waitForTimeout(250);
await page.keyboard.press('F1');
await page.waitForTimeout(250);
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(400);
await page.mouse.down();
await page.waitForTimeout(320);
await page.mouse.up();
await page.waitForTimeout(120);
const burst = await read();
const burstPng = await page.screenshot({ path: resolve(outDir, 'damage-pop-burst.png') });

// Everything must be reaped once the animations finish.
await page.waitForTimeout(1400);
const settled = await read();

// ---- the rise must be one continuous flight ----------------------------
// The first version put the whole life in a single keyframe list with a mid
// stop, and because CSS easing runs between every pair of keyframes the label
// decelerated to a standstill twice: it visibly rose, hung, then rose again.
// Sample the actual screen position every 60 ms and require a monotonic climb
// that is largely done early.
await page.keyboard.press('F1');
await page.waitForTimeout(200);
await page.keyboard.press('Digit3');
await page.waitForTimeout(250);
await page.keyboard.press('F1');
await page.waitForTimeout(250);
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(400);
await page.mouse.down();
await page.waitForTimeout(50);
await page.mouse.up();
const rise = [];
for (let i = 0; i < 13; i += 1) {
  rise.push(
    await page.evaluate(() => {
      const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
      // The flight transform lives on the label; the wrapper is the static
      // anchor, so measuring the wrapper would report a perfectly still popup.
      const el = root?.querySelector('[data-part="pops"] > .pop > span');
      if (!el) return null;
      return Number(el.getBoundingClientRect().top.toFixed(2));
    }),
  );
  await page.waitForTimeout(60);
}

const track = rise.filter((y) => typeof y === 'number');
const travelled = track.length > 1 ? track[0] - track[track.length - 1] : 0;
// Front-loaded: by ~45% of the 780 ms life the label should already be most of
// the way up. The stalled version sat at 34% there.
const early = track.length > 6 ? track[0] - track[6] : 0;
const riseMonotonic = track.every((y, i) => i === 0 || y <= track[i - 1] + 0.6);

const nearCentre = (pop) => {
  const x = Number.parseFloat(pop.left);
  const y = Number.parseFloat(pop.top);
  return Math.abs(x - 50) < 14 && Math.abs(y - 50) < 18;
};

const bodyPop = bodyShot.pops[0];
const headPop = headShot.pops[0];

const checks = {
  bodyPopupSpawned: bodyShot.popCount === 1,
  bodyValueMatchesGm: bodyPop !== undefined && Number(bodyPop.text) === gmDamage,
  bodyPopupNearCrosshair: bodyPop !== undefined && nearCentre(bodyPop),
  bodyPopupDrifts: bodyPop !== undefined && bodyPop.dx !== '' && bodyPop.dy !== '',
  bodyPopupIsNotHead: bodyPop !== undefined && !bodyPop.head,
  popupExpiry: afterBodyExpired.popCount === 0,
  headPopupSpawned: headShot.popCount === 1,
  headValueIsOneAndHalf: headPop !== undefined && Number(headPop.text) === gmDamage * 1.5,
  headPopupFlagged: headPop !== undefined && headPop.head === true,
  burstStacks: burst.popCount >= 3,
  burstBounded: burst.popCount <= 24,
  allReaped: settled.popCount === 0,
  probeMirrorWorks: settled.dmgProbe.startsWith('-') || settled.dmgProbe.startsWith('HEAD'),
  riseSampled: track.length >= 8,
  riseMoves: travelled >= 25,
  riseMonotonic,
  riseFrontLoaded: travelled > 0 && early / travelled >= 0.5,
};

const report = {
  riseTrack: rise,
  travelled: Number(travelled.toFixed(2)),
  earlyTravel: Number(early.toFixed(2)),
  gmDamage,
  bodyShot,
  afterBodyExpired,
  headShot,
  burstCount: burst.popCount,
  settled,
  screenshots: [bodyShotPng, headShotPng, burstPng].length,
  checks,
  pass: Object.values(checks).every(Boolean),
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'damage-pop-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
