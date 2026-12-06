/**
 * Incoming-round visual capture: wake the AI, stand in the open and grab a
 * burst of frames so at least one lands with a round in the air.
 *
 * The check is visual on purpose — the complaint was about the shape (a bar
 * spanning muzzle to impact). A round is now a 1.3 m streak flying at the
 * weapon's bullet speed, so a caught frame should show a short segment in the
 * air, never a line reaching the player.
 */
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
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

// F1 · 4 wakes the dummies, F1 closes the panel.
await page.keyboard.press('F1');
await page.waitForTimeout(300);
await page.keyboard.press('Digit4');
await page.waitForTimeout(300);
await page.keyboard.press('F1');
await page.waitForTimeout(600);

// 120 frames back-to-back (~0.2 s apart): a live round is on screen for under
// a tenth of a second, so only a long burst of frames is guaranteed to catch
// several of them. Each frame's health is recorded alongside it — the dummies
// stop firing while the pilot is redeploying, so a frame with hp 0 can never
// contain a round and is not worth scanning.
const frames = [];
for (let i = 0; i < 120; i += 1) {
  const name = `enemy-tracer-${String(i).padStart(3, '0')}.png`;
  await page.screenshot({ path: resolve(outDir, name) });
  const hp = await page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const text = root?.querySelector('[data-part="hp"]')?.textContent?.trim() ?? '';
    return Number(text) || 0;
  });
  frames.push({ f: name, hp });
}
writeFileSync(resolve(outDir, 'enemy-tracer-frames.json'), JSON.stringify(frames, null, 2));

console.log(JSON.stringify({ frames: frames.length, alive: frames.filter((f) => f.hp > 0).length, errors, pass: errors.length === 0 }, null, 2));
await browser.close();
process.exit(errors.length === 0 ? 0 : 1);
