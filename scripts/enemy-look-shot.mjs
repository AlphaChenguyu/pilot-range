/**
 * Archetype look sheet: frames a human can check the three bodies against.
 * No assertions — this exists to be looked at.
 *
 *   look-*.png   swept view of the west lane (assault + marksman)
 *   heavy-*.png  walk east around the wall, close enough to read the heavy
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const outDir = resolve('.forgeax/smoke');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const look = async (dx, dy = 0) => {
  await page.evaluate(
    ([x, y]) => {
      for (const c of [...document.querySelectorAll('canvas')]) {
        const ev = new PointerEvent('pointermove', {
          pointerType: 'mouse',
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(ev, 'movementX', { value: x });
        Object.defineProperty(ev, 'movementY', { value: y });
        c.dispatchEvent(ev);
      }
    },
    [dx, dy],
  );
  await page.waitForTimeout(110);
};

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const t = get('pos');
    return {
      x: Number((t.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? 0),
      z: Number((t.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? 0),
      hdg: Number((t.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? 0),
      onTarget: root?.querySelector('[data-part="target"]')?.classList.contains('on') ?? false,
      blips: get('blips')
        .split(';')
        .filter(Boolean)
        .map((pair) => {
          const [r, f] = pair.split(',').map(Number);
          return { r, f };
        }),
    };
  });

const hold = async (key, until, limit = 60) => {
  await page.keyboard.down(key);
  for (let i = 0; i < limit; i += 1) {
    await page.waitForTimeout(120);
    if (await until(await read())) break;
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(220);
};

// ---- west lane: assault (orange) and marksman (blue) --------------------
await look(0, -120);
await page.waitForTimeout(300);
await page.screenshot({ path: resolve(outDir, 'look-00.png') });
for (const step of [1, 2]) {
  await look(120, 0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(outDir, `look-0${step}.png`) });
}

// ---- go round the wall to the heavy -------------------------------------
// The heavy stands east of the straight wall, so the only way to see it from
// the pilot start is to walk south past the wall's end, east, then north again.
// Timed presses + a heading correction; the radar is printed for sanity.
const DEG_PER_PX = 0.234;
const faceHeading = async (want) => {
  for (let i = 0; i < 4; i += 1) {
    const h = (await read()).hdg;
    const delta = (((want - h) % 360) + 540) % 360 - 180;
    if (Math.abs(delta) < 4) break;
    await look(-delta / DEG_PER_PX, 0);
  }
};
const press = async (key, ms) => {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
  await page.waitForTimeout(260);
};

await faceHeading(0);
await press('KeyW', 3200);
await page.screenshot({ path: resolve(outDir, 'heavy-route-1.png') });
await press('KeyD', 2100);
await page.screenshot({ path: resolve(outDir, 'heavy-route-2.png') });
await faceHeading(180);
await press('KeyW', 2600);
await faceHeading(0);
await page.screenshot({ path: resolve(outDir, 'heavy-route-3.png') });

await look(0, -240);
for (let i = 0; i < 10; i += 1) {
  await page.waitForTimeout(130);
  await page.screenshot({ path: resolve(outDir, `heavy-pitch-${String(i).padStart(2, '0')}.png`) });
  await look(0, 30);
}

console.log(JSON.stringify({ end: await read() }, null, 2));
await browser.close();
