/**
 * Headless probe: the TTF2 flat-wall rule from the real build.
 *
 * Attach to the long wall, kick off it, and immediately press back in.
 * Pass:
 *   1. for wallSameWallLock seconds after the kick the SAME wall refuses to
 *      re-attach (no WALL state), even though the pilot is airborne on it,
 *   2. once the lock expires, pressing back in attaches again.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';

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
    const pos = get('pos');
    const x = Number((pos.match(/x\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const y = Number((pos.match(/y\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    const z = Number((pos.match(/z\s*(-?\d+\.?\d*)/) ?? [])[1] ?? NaN);
    return { speed: Number(get('speed')), state: get('state'), x, y, z };
  });

// 1. North first (the long wall body spans z -7..11; spawn z 14 is south of it).
await page.keyboard.press('ShiftLeft');
await page.keyboard.down('KeyW');
await page.waitForTimeout(400);

// 2. Strafe east into the wall's west face.
await page.keyboard.down('KeyD');
let pressed = false;
for (let i = 0; i < 25; i += 1) {
  await page.waitForTimeout(80);
  const s = await read();
  if (s.x >= 8.85 || s.state.startsWith('WALL')) {
    pressed = true;
    break;
  }
}

// 3. Jump to attach; release W so the post-kick drift stays in the wall's span.
await page.keyboard.press('Space');
let attach = null;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(60);
  const s = await read();
  if (s.state.startsWith('WALL')) {
    attach = { x: s.x, y: s.y, z: s.z };
    break;
  }
}
await page.keyboard.up('KeyW');

let result;
if (attach === null) {
  result = { pass: false, reason: 'never attached to the long wall' };
} else {
  // 4. Kick off the wall; S goes down in the same input batch so the kick's
  //    tangent steer bends the drift south (keeps the pilot in the wall span)
  //    and the air budget pulls them back onto the same face while airborne.
  await page.keyboard.down('Space');
  await page.keyboard.down('KeyS');
  await page.keyboard.up('Space');
  let kickedAt = null;
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(40);
    const s = await read();
    if (!s.state.startsWith('WALL')) {
      kickedAt = Date.now();
      break;
    }
  }

  if (kickedAt === null) {
    result = { pass: false, reason: 'kick never left the wall', attach };
  } else {
    // 5. Locked window: pressing back in must NOT re-attach the same wall.
    let earlyAttach = null;
    const samples = [];
    while (Date.now() - kickedAt < 2300) {
      await page.waitForTimeout(70);
      const s = await read();
      samples.push({ t: +((Date.now() - kickedAt) / 1000).toFixed(2), state: s.state, x: s.x, z: s.z });
      if (s.state.startsWith('WALL')) {
        earlyAttach = s;
        break;
      }
    }

    // 6. After the lock expires: drop S, run north along the wall (the camera
    //    still faces north — the run's forward commitment), jump and press in.
    //    A southward S-run with a north-facing camera is a backpedal and must
    //    legitimately be refused by the facing gate, not the wall lock.
    const waited = Math.max(0, 2400 - (Date.now() - kickedAt));
    await page.waitForTimeout(waited);
    await page.keyboard.up('KeyS');
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(350);
    await page.keyboard.press('Space');
    let reattach = null;
    for (let i = 0; i < 30; i += 1) {
      await page.waitForTimeout(60);
      const s = await read();
      if (s.state.startsWith('WALL')) {
        reattach = { t: +((Date.now() - kickedAt) / 1000).toFixed(2), x: s.x, z: s.z };
        break;
      }
    }
    result = { attach, earlyAttach, reattach, samples, pass: earlyAttach === null && reattach !== null };
  }
  await page.keyboard.up('KeyS');
}

await page.keyboard.up('KeyD');
await page.keyboard.up('ShiftLeft');
console.log(JSON.stringify(result, null, 2));
await page.screenshot({ path: resolve('.forgeax/smoke/wallrun-samelock.png') });
await browser.close();
if (result.pass !== true) process.exitCode = 1;
