/**
 * Secondary-weapon regression: the two-slot arsenal.
 *
 * Proves the swap changes the HUD (label, count, icon), that each slot keeps its
 * own magazine, that the Wingman is semi-auto (holding the trigger is still one
 * round), that it hits for 55 body / 110 head at the GM default, and that a swap
 * cancels a reload instead of granting a free one.
 * Headless browser only - never touches the user's mouse or keyboard.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const SENS = 0.0022;

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(500);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const target = root?.querySelector('[data-part="target"]');
    // The reticle is styled per weapon, so read back what the player sees:
    // which variant is active and whether its parts are actually painted.
    const cross = root?.querySelector('[data-part="crosshair"]');
    const tick = cross?.querySelector('.ch-up');
    const ring = cross?.querySelector('.ch-ring');
    const opacity = (node) => (node ? Number(getComputedStyle(node).opacity) : -1);
    // The last damage number the realm published. This is the honest readout
    // for a headshot: 110 kills a 45 hp dummy outright, and a dead dummy drops
    // out of the target panel, so an hp delta would read as "0 damage".
    const dmgText = get('dmg');
    // One weapon frame: the live icon sits in the frame, the reserve is the
    // faint silhouette below it. Swapping swaps the two srcs.
    const iconSrc = (k) => root?.querySelector(`[data-part="${k}"]`)?.getAttribute('src') ?? '';
    return {
      dmgText,
      dmgValue: Number((dmgText.match(/-(\d+\.?\d*)$/) ?? [])[1] ?? 0),
      dmgHead: dmgText.startsWith('HEAD'),
      ammo: Number(get('ammo')) || 0,
      max: get('ammo-max'),
      status: get('ammo-status'),
      iconSig: `${iconSrc('weapon-icon').length}:${iconSrc('weapon-icon').slice(-24)}`,
      ghostSig: `${iconSrc('weapon-ghost').length}:${iconSrc('weapon-ghost').slice(-24)}`,
      ghostKey: get('weapon-ghost-key'),
      targetHp: Number((get('target-hp').match(/\d+\.?\d*/) ?? [])[0] ?? 0),
      targetOn: target?.classList.contains('on') ?? false,
      targetHead: target?.classList.contains('zone-head') ?? false,
      reticle: cross?.dataset.weapon ?? '',
      tickOpacity: opacity(tick),
      ringOpacity: opacity(ring),
      gmOpen: root?.querySelector('[data-part="gm"]')?.classList.contains('on') ?? false,
    };
  });

/** Centre crop: the reticle is 30 px wide, so a 120 px box is plenty. */
const reticleShot = (path) =>
  page.screenshot({ path, clip: { x: 580, y: 300, width: 120, height: 120 } });

// Face a dummy and aim at the chest. Measured, not guessed: the head hitbox is
// only ~0.3 m tall and the eye sits almost level with its top edge, so the
// headshot below is found by walking the aim up until the HUD reports the head
// zone rather than by trusting a nominal eye height.
const aimYawPx = Math.PI / 4 / SENS;
const BODY_PITCH = 0.0846;
const aimPitchPx = BODY_PITCH / SENS;
await page.mouse.move(640 + aimYawPx, 360 + aimPitchPx, { steps: 12 });
await page.waitForTimeout(400);

const start = await read();
const carReticlePng = await reticleShot(resolve(outDir, 'reticle-car.png'));

// ---- swap to the sidearm -------------------------------------------------
// Slot keys, not a cycle key: 2 selects the Wingman outright.
await page.keyboard.press('Digit2');
await page.waitForTimeout(400);
const swapped = await read();
const swappedPng = await page.screenshot({ path: resolve(outDir, 'weapon-wingman.png') });
const wingmanReticlePng = await reticleShot(resolve(outDir, 'reticle-wingman.png'));

// Pressing the slot you are already holding must be a no-op - a cycling
// binding would wrap around to the rifle here.
await page.keyboard.press('Digit2');
await page.waitForTimeout(250);
const reselect = await read();

// ---- semi-auto: holding the trigger is still one round -------------------
await page.mouse.down();
await page.waitForTimeout(600);
await page.mouse.up();
await page.waitForTimeout(300);
const held = await read();

// ---- damage: 55 body at the GM default of 20 ------------------------------
const bodyDamage = swapped.targetHp - held.targetHp;

// ---- headshot: 110 ------------------------------------------------------
// The head hitbox is only ~0.3 m tall and the eye sits near the top of it, so
// a pitch computed from nominal numbers misses as often as it hits. Walk the
// aim up one pixel at a time and let the HUD's own hitbox readout say when the
// crosshair is on the head - then the shot is a real end-to-end test rather
// than a trigonometry exam.
let headAimSteps = 0;
let onHead = false;
let cursorY = 360 + aimPitchPx;
for (; headAimSteps < 40; headAimSteps += 1) {
  const probe = await read();
  if (probe.targetOn && probe.targetHead) {
    onHead = true;
    break;
  }
  cursorY -= 1;
  await page.mouse.move(640 + aimYawPx, cursorY);
  await page.waitForTimeout(90);
}
const beforeHead = await read();
await page.mouse.down();
await page.waitForTimeout(60);
await page.mouse.up();
await page.waitForTimeout(300);
const afterHead = await read();
const headDamage = beforeHead.targetHp - afterHead.targetHp;
const headPng = await page.screenshot({ path: resolve(outDir, 'weapon-wingman-head.png') });

// ---- swap back: the rifle still has its own magazine ---------------------
await page.keyboard.press('Digit1');
await page.waitForTimeout(400);
const backToCar = await read();
const carPng = await page.screenshot({ path: resolve(outDir, 'weapon-car-back.png') });

// ---- a swap cancels a reload instead of finishing it --------------------
await page.mouse.down();
await page.waitForTimeout(90);
await page.mouse.up();
await page.waitForTimeout(120);
await page.keyboard.press('KeyR');
await page.waitForTimeout(150);
const reloading = await read();
await page.keyboard.press('Digit2');
await page.waitForTimeout(150);
const midReloadSwap = await read();
// Wait past the CAR's 1.55 s reload *while holding the pistol*. If the timer
// kept running in the background, the rifle would come back topped up.
await page.waitForTimeout(1600);
const afterCancel = await read();
await page.keyboard.press('Digit1');
await page.waitForTimeout(500);
const carAfterCancel = await read();

// ---- the GM panel owns the number row while it is open -------------------
// 1 / 2 are the panel's "enemies" and "respawn" there. Pressing one must not
// also swap the gun - the two rules apply to the same keypress.
await page.keyboard.press('F1');
await page.waitForTimeout(250);
const panelOpen = await read();
await page.keyboard.press('Digit2');
await page.waitForTimeout(350);
const panelDigit = await read();
await page.keyboard.press('F1');
await page.waitForTimeout(250);
const panelClosed = await read();
await page.keyboard.press('Digit2');
await page.waitForTimeout(450);
const afterPanel = await read();

const checks = {
  startsOnCar: start.status === 'CAR SMG' && start.max === '| 30' && start.ammo === 30,
  swapShowsWingman: swapped.status === 'WINGMAN' && swapped.max === '| 6',
  swapShowsFullPistolMag: swapped.ammo === 6,
  // Re-pressing the held slot changes nothing: the binding selects, it does
  // not cycle.
  slotKeyIsIdempotent: reselect.status === 'WINGMAN' && reselect.ammo === swapped.ammo,
  swapChangesSlot:
    swapped.iconSig !== start.iconSig &&
    swapped.ghostSig !== start.ghostSig &&
    swapped.ghostSig === start.iconSig &&
    swapped.iconSig === start.ghostSig,
  semiAutoOneRound: held.ammo === swapped.ammo - 1,
  bodyDamage55: held.dmgValue === 55 && !held.dmgHead,
  headZoneReached: onHead,
  headshot110: afterHead.dmgValue === 110 && afterHead.dmgHead,
  // No rifle round was fired before the swap, so both slots must still hold
  // exactly what they started with - the pistol's two rounds never touched it.
  swapBackKeepsCarMag: backToCar.status === 'CAR SMG' && backToCar.ammo === start.ammo,
  carReticleIsCross:
    start.reticle === 'car' && start.tickOpacity > 0.5 && start.ringOpacity < 0.5,
  wingmanReticleIsRing:
    swapped.reticle === 'wingman' && swapped.ringOpacity > 0.5 && swapped.tickOpacity < 0.5,
  swapBackRestoresCross: backToCar.reticle === 'car' && backToCar.tickOpacity > 0.5,
  reloadStarts: reloading.status === 'RELOADING',
  swapCancelsReload:
    (midReloadSwap.status === 'WINGMAN' || midReloadSwap.status === 'DRAWING') &&
    afterCancel.ammo === held.ammo - 1,
  reloadStaysCancelled:
    carAfterCancel.status === 'CAR SMG' && carAfterCancel.ammo === reloading.ammo,
  // The GM panel is modal over the number row: pressing 2 there is "respawn",
  // and must not swap the weapon on the same keypress.
  gmPanelOwnsSlotKeys:
    panelOpen.gmOpen === true &&
    panelClosed.gmOpen === false &&
    panelDigit.status === panelOpen.status,
  // ...and the slot keys come straight back once it closes.
  slotKeysReturnAfterPanel: afterPanel.status === 'WINGMAN',
  noPageErrors: errors.length === 0,
};

const report = {
  pageErrors: errors,
  start,
  swapped,
  reselect,
  held,
  bodyDamage,
  headAimSteps,
  onHead,
  headDamage,
  backToCar,
  reloading,
  midReloadSwap,
  afterCancel,
  carAfterCancel,
  panelOpen,
  panelDigit,
  panelClosed,
  afterPanel,
  screenshots: [swappedPng, headPng, carPng, carReticlePng, wingmanReticlePng].length,
  checks,
  pass: Object.values(checks).every(Boolean),
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'weapon-swap-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(report.pass ? 0 : 1);
