/** Burst-capture the pilot tracer: fire the Wingman downrange, screenshot mid-flight frames. */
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
await page.waitForTimeout(1500);
// CAR at 846 rpm keeps a round in the air almost continuously, which is the
// best odds of catching a streak in a still frame.
await page.keyboard.press('Digit1');
await page.waitForTimeout(600);
await page.mouse.down();
for (let i = 0; i < 10; i++) {
  await page.screenshot({ path: resolve(outDir, `tracer-${i}.png`) });
  await page.waitForTimeout(40);
}
await page.mouse.up();
// A second later nothing should be left hanging in the air: the streaks are
// transient, and a stuck box here is the bug this probe exists for.
await page.waitForTimeout(1000);
await page.screenshot({ path: resolve(outDir, 'tracer-clear.png') });
const ammo = await page.evaluate(() => {
  const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  return root?.querySelector('[data-part="ammo"]')?.textContent?.trim() ?? '';
});
console.log(JSON.stringify({ ammo, errors: errors.length }));
await browser.close();
