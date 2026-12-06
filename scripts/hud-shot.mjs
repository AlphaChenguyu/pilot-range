/** One-shot screenshot of the TTF2-style HUD: minimap, loadout cluster, radar blips. */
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
await page.waitForTimeout(2000);
// Turn toward the dummy line so the radar shows blips, then take the shot.
const s = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const g = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
  return {
    ult: g('ab-ult-val'),
    stim: g('ab-stim-val'),
    frag: g('ab-frag-val'),
    ammo: g('ammo'),
    slots: root?.querySelectorAll('.gunbox').length ?? 0,
    minimap: Boolean(root?.querySelector('[data-part="minimap"]')),
    hpVisible: Boolean(root?.querySelector('.health')),
    cardVisible: Boolean(root?.querySelector('.player-card')),
  };
});
console.log(JSON.stringify(s, null, 2));
await page.screenshot({ path: resolve(outDir, 'ttf2-hud.png') });
console.log('errors:', errors.length);
await browser.close();
