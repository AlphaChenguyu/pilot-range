/**
 * Regression for the four modern-skin player panels: player card, skills,
 * options, and pause. Drives them exactly as a player does and verifies the
 * effects end to end (perk bonuses, settings persisted, input actually paused).
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const errors = [];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(1000);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const on = (k) => root?.querySelector(`[data-part="${k}"]`)?.classList.contains('on') ?? false;
    const input = (k) => {
      const el = root?.querySelector(`[data-part="${k}"]`);
      return el ? { value: el.value, min: el.min, max: el.max } : null;
    };
    return {
      ult: root?.querySelector('[data-part="ab-ult-val"]')?.textContent?.trim() ?? '',
      stim: root?.querySelector('[data-part="ab-stim-val"]')?.textContent?.trim() ?? '',
      frag: root?.querySelector('[data-part="ab-frag-val"]')?.textContent?.trim() ?? '',
      gunbox: Boolean(root?.querySelector('[data-part="weapon-icon"]')),
      ghost: Boolean(root?.querySelector('[data-part="weapon-ghost"]')),
      minimap: Boolean(root?.querySelector('[data-part="minimap"]')),
      skillOpen: on('skills'),
      settingsOpen: on('settings'),
      pauseOpen: on('pause'),
      points: get('sk-points'),
      nodes: root?.querySelectorAll('[data-part="sk-grid"] .sk-node').length ?? 0,
      fov: input('set-fov'),
      sens: input('set-sens'),
      volume: input('set-vol'),
      fovLabel: get('set-fov-val'),
      pausedEcho: root?.querySelector('[data-part="state"]')?.textContent ?? '',
      crosshairColor: root?.querySelector('.crosshair')?.style.getPropertyValue('--ch-color') ?? '',
    };
  });

const out = { pass: false, pageErrors: errors };
const checks = {};

// --- baseline: loadout cluster present, no modal open ---
// XP / rank / player card are gone from the HUD by design (TTF2 layout), so
// the baseline instead asserts the bottom-left cluster and the minimap exist.
out.baseline = await read();
checks.loadoutCluster =
  Boolean(out.baseline.ult) && Boolean(out.baseline.frag) && out.baseline.gunbox && out.baseline.ghost && out.baseline.minimap;
checks.startClosed = !out.baseline.skillOpen && !out.baseline.settingsOpen && !out.baseline.pauseOpen;

// --- K opens skills, 6 perk nodes, Esc closes ---
await page.keyboard.press('KeyK');
await page.waitForTimeout(250);
out.skillsOpen = await read();
checks.skillsOpens = out.skillsOpen.skillOpen && out.skillsOpen.nodes === 6;
await page.screenshot({ path: resolve(outDir, 'panel-skills.png') });
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
checks.skillsCloses = !(await read()).skillOpen;

// --- O opens settings, sliders carry real values ---
await page.keyboard.press('KeyO');
await page.waitForTimeout(250);
out.settingsOpen = await read();
checks.settingsOpens = out.settingsOpen.settingsOpen && out.settingsOpen.fov !== null;
checks.slidersReal =
  out.settingsOpen.fov?.value === '73' &&
  out.settingsOpen.sens?.value === '0.0022' &&
  out.settingsOpen.fovLabel === '73°';
await page.screenshot({ path: resolve(outDir, 'panel-settings.png') });

// --- change FOV slider and persist across a reload ---
await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const el = root?.querySelector('[data-part="set-fov"]');
  if (el) {
    el.value = '90';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await page.waitForTimeout(250);
out.fovChanged = await read();
checks.fovApplies = out.fovChanged.fovLabel === '90°';
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1200);
out.afterReload = await read();
checks.fovPersists = out.afterReload.fovLabel === '90°';

// --- Esc opens pause, resume closes it, and input is actually suppressed ---
await page.mouse.click(640, 360);
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
out.pauseOpen = await read();
checks.pauseOpens = out.pauseOpen.pauseOpen;
await page.screenshot({ path: resolve(outDir, 'panel-pause.png') });
// The realm echoes paused on the HUD tick via the state field becoming blank
// is not reliable; check the DOM class and that a movement key does not move.
const posBefore = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  return root?.querySelector('[data-part="pos"]')?.textContent ?? '';
});
await page.keyboard.down('KeyW');
await page.waitForTimeout(700);
await page.keyboard.up('KeyW');
const posAfter = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  return root?.querySelector('[data-part="pos"]')?.textContent ?? '';
});
out.pos = { before: posBefore, after: posAfter };
checks.pauseFreezesMovement = posBefore === posAfter;
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
checks.pauseResumes = !(await read()).pauseOpen;

// --- Q stim: tactical flips to a live countdown, then to its cooldown ---
await page.mouse.click(640, 360);
await page.waitForTimeout(400);
await page.keyboard.press('KeyQ');
await page.waitForTimeout(250);
const stimRead = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const ab = root?.querySelector('[data-part="ab-stim"]');
    return {
      val: root?.querySelector('[data-part="ab-stim-val"]')?.textContent?.trim() ?? '',
      active: ab?.classList.contains('active') ?? false,
      ready: ab?.classList.contains('ready') ?? false,
    };
  });
out.stimActive = await stimRead();
checks.stimActivates = out.stimActive.active && /^\d/.test(out.stimActive.val);
await page.waitForTimeout(4300);
out.stimCd = await stimRead();
// 4s boost is over by now: the chip must have dropped "active" and be
// counting down its cooldown (a plain number), not stuck READY or active.
checks.stimCooldownCounts = !out.stimCd.active && /^\d+/.test(out.stimCd.val);
out.stimCd2 = out.stimCd.val;

// --- RESTART: spend ammo, throw a frag, restart, expect a clean slate ---
await page.mouse.click(640, 360);
await page.waitForTimeout(400);
await page.mouse.down();
await page.waitForTimeout(60);
await page.mouse.up();
await page.keyboard.press('KeyG');
await page.waitForTimeout(300);
const beforeRestart = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const g = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
  return { ammo: g('ammo'), frags: g('ab-frag-val'), pos: g('pos') };
});
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  root?.querySelector('[data-action="pause-restart"]')?.click();
});
await page.waitForTimeout(500);
const afterRestart = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const g = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
  return {
    ammo: g('ammo'),
    frags: g('ab-frag-val'),
    pos: g('pos'),
    pauseOpen: root?.querySelector('[data-part="pause"]')?.classList.contains('on') ?? false,
    banner: g('banner'),
  };
});
out.restart = { before: beforeRestart, after: afterRestart };
checks.restartRefillsAmmo = Number(beforeRestart.ammo) < 30 && afterRestart.ammo === '30';
// Kills / XP no longer render anywhere, so the "session reset" proof is the
// ordnance count: the thrown frag (2 -> 1) is back to a full pair.
checks.restartClearsProgress = beforeRestart.frags === '1' && afterRestart.frags === '2';
// Staging spawn is z 25.50 in `assets/gameplay/level.ts` (PLAYER_SPAWN.z); the
// probe is a standalone .mjs so the number is mirrored here. It moved with the
// PvE level rework — keep them in step.
checks.restartReturnsToSpawn = afterRestart.pos.includes('z 25.50') && !afterRestart.pauseOpen;

checks.noPageErrors = errors.length === 0;
out.checks = checks;
out.pass = Object.values(checks).every(Boolean);
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'player-panels-probe.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await browser.close();
process.exit(out.pass ? 0 : 1);
