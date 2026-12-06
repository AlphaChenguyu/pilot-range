/**
 * Enemy-fire regression:
 *  1. dummies still shoot (LOS must not mute them),
 *  2. every hit raises the directional damage ring with a bearing,
 *  3. no page errors after the tracer/scene changes.
 * Headless browser only - never touches the user's mouse or keyboard.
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
await page.waitForTimeout(1200);
await page.mouse.click(640, 360);
await page.waitForTimeout(400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const part = (k) => root?.querySelector(`[data-part="${k}"]`);
    const ring = part('hurtdir');
    const rot = /rotate\((-?\d+(?:\.\d+)?)deg\)/.exec(ring?.style.transform ?? '');
    return {
      hp: Number(part('hp')?.textContent?.trim() ?? 0) || 0,
      hurt: part('hurt')?.classList.contains('on') ?? false,
      ringOn: ring?.classList.contains('on') ?? false,
      ringDeg: rot === null ? null : Number(rot[1]),
      banner: part('banner')?.textContent?.trim() ?? '',
    };
  });

// AI ships off: this probe is about enemy fire, so wake it up first (F1 · 4).
await page.keyboard.press('F1');
await page.waitForTimeout(200);
await page.keyboard.press('Digit4');
await page.waitForTimeout(250);
await page.keyboard.press('F1');
await page.waitForTimeout(250);

// Stand still in the open at spawn: every dummy with a clear line opens fire.
const trace = [];
let shotAt = null;
for (let i = 0; i < 60; i += 1) {
  const state = await read();
  trace.push(state);
  if (shotAt === null && (state.hp < 100 || state.hurt)) shotAt = { at: i * 150, ...state };
  if (state.hp <= 0) break;
  await page.waitForTimeout(150);
}

// Capture the moment a hit lands, when the ring is lit.
let shot = null;
for (let i = 0; i < 40; i += 1) {
  const state = await read();
  if (state.ringOn || state.hurt) {
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: resolve(outDir, 'enemy-hit.png') });
    // Crosshair neighbourhood, 3x zoom target: the direction ring lives here.
    await page.screenshot({
      path: resolve(outDir, 'enemy-hit-ring.png'),
      clip: { x: 490, y: 210, width: 300, height: 300 },
    });
    shot = state;
    break;
  }
  await page.waitForTimeout(100);
}

const hpValues = [...new Set(trace.map((s) => s.hp))];
const report = {
  pageErrors: errors,
  firstHit: shotAt,
  sampleHit: shot,
  hpValues,
  tookDamage: trace.some((s) => s.hp < 100),
  ringBearings: [...new Set(trace.filter((s) => s.ringDeg !== null).map((s) => s.ringDeg))],
  died: trace.some((s) => s.hp <= 0),
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'enemy-los-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
