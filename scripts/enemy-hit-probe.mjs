/**
 * Hit-response probe: shoot a grunt that cannot see you, then watch it react.
 *
 * Setup is the one from `enemy-back-probe`: walk past dummy D until it is ~7 m
 * behind, then look back at it and switch the AI on. D faces away, so it has no
 * visual contact — a round into its back is the only stimulus it gets.
 *
 * Two things used to be true and must not be any more:
 *   1. damage did not reach the AI at all — hp dropped and the body kept
 *      patrolling, because nothing connected `applyDamage` to behaviour;
 *   2. even if it had noticed, a blind body was forbidden from turning, so it
 *      would have stood there bleeding at its own back.
 *
 * What must hold: the body leaves idle, comes around toward the shooter, and
 * only then (now that it can see) may it engage.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

const DEG = Math.PI / 180;
const outDir = resolve('.forgeax/smoke');
const errors = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(7000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const blips = get('blips')
      .split(';')
      .filter(Boolean)
      .map((pair) => {
        const [r, f] = pair.split(',').map(Number);
        return { r, f };
      });
    const enemies = get('enemy-states')
      .split(',')
      .filter(Boolean)
      .map((entry) => {
        const [state, yaw, sees] = entry.split('@');
        return { state: state ?? '', yaw: Number(yaw) || 0, sees: sees === '1' };
      });
    const posText = get('pos');
    return {
      enemies,
      blips,
      // Heading lives inside the position readout, not its own part:
      // "x 0.00 · y 0.93 · z -10.42 · ev 1.80 · hdg 180 · fov 73.0"
      hdg: Number((posText.match(/hdg\s*(-?\d+\.?\d*)/) ?? [])[1] ?? 0),
      hp: Number(get('hp')) || 0,
      ammo: Number(get('ammo')) || 0,
      targetHp: Number((get('target-hp').match(/\d+\.?\d*/) ?? [])[0] ?? 0),
      targetOn: root?.querySelector('[data-part="target"]')?.classList.contains('on') ?? false,
    };
  });

/**
 * Pointer lock swallows synthetic mouse.move, so aim by dispatching the event
 * the engine actually listens for: `pointermove` on the render canvas, with
 * `pointerType: "mouse"` (it ignores anything else) and `movementX/Y` defined
 * after construction (they are not part of PointerEventInit and silently
 * arrive as 0 when passed to the constructor).
 */
const look = async (dx, dy = 0) => {
  await page.evaluate(
    ([x, y]) => {
      const canvases = [...document.querySelectorAll('canvas')];
      const targets = canvases.length > 0 ? canvases : [document.body];
      for (const c of targets) {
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
  await page.waitForTimeout(70);
};

const hdgOf = (s) => (((s.hdg % 360) + 360) % 360);

// ---- walk past the near grunt and turn back onto it ----------------------
await page.keyboard.down('KeyW');
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(150);
  const s = await read();
  if (s.blips[3] && s.blips[3].f < -7) break;
}
await page.keyboard.up('KeyW');
await page.waitForTimeout(350);
const behind = await read();

// Turn ~180° so the body is straight ahead, then tilt the reticle onto it.
// The HUD target panel is the authority: it only lights up when the crosshair
// is over a live dummy, which is a far better alignment signal than a heading.
// Turn onto ~180 deg with a closed loop. A fixed `look(180)` step assumed the
// engine's units-per-degree, which changed between 0.4.8 and 0.5.0 — the loop
// then stopped 84 deg short and every round missed. Calibrate once, then
// correct proportionally so the aim does not depend on the sentitivity.
const calibBefore = hdgOf(await read());
await look(200, 0);
const calibAfter = hdgOf(await read());
const unitsPerDeg = Math.max(
  1,
  Math.abs(200 / (Math.abs((((calibAfter - calibBefore) % 360) + 540) % 360 - 180) || 1)),
);
for (let i = 0; i < 12; i += 1) {
  const s = await read();
  const err = (((180 - hdgOf(s)) % 360) + 540) % 360 - 180;
  if (Math.abs(err) < 12) break;
  await look(err * unitsPerDeg, 0);
}
let onTarget = false;
for (let i = 0; i < 16; i += 1) {
  const s = await read();
  if (s.targetOn) {
    onTarget = true;
    break;
  }
  await look(0, 30);
}
await page.waitForTimeout(250);
const aimed = await read();
await page.screenshot({ path: resolve(outDir, 'hit-aimed.png') });

// ---- wake the squad; D is facing away, so it stays idle -----------------
await page.keyboard.press('F1');
await page.waitForTimeout(280);
await page.keyboard.press('Digit4');
await page.waitForTimeout(280);
await page.keyboard.press('F1');
// Fire inside the wake beat: after it, the body starts patrolling and walks
// out of the reticle (assault grunts cover 4.4 m/s), and the probe ends up
// shooting at furniture.
await page.waitForTimeout(900);
// Re-acquire: the crosshair must be on the body at the moment of the shot.
for (let i = 0; i < 10; i += 1) {
  const s = await read();
  if (s.targetOn) break;
  await look(0, Math.random() < 0.5 ? 20 : -20);
}
const before = await read();
const yawBefore = before.enemies[3]?.yaw ?? 0;

// ---- shoot it in the back ----------------------------------------------
const hps = [];
for (let shot = 0; shot < 6; shot += 1) {
  await page.mouse.down();
  await page.waitForTimeout(140);
  await page.mouse.up();
  await page.waitForTimeout(320);
  const s = await read();
  hps.push(s.targetHp);
  // Five CAR rounds kill; stop as soon as the panel shows a hit below full.
  if (s.targetHp > 0 && s.targetHp < 100) break;
}
await page.screenshot({ path: resolve(outDir, 'hit-shot.png') });

const timeline = [];
for (let i = 0; i < 14; i += 1) {
  await page.waitForTimeout(200);
  timeline.push(await read());
}
await page.screenshot({ path: resolve(outDir, 'hit-reaction.png') });

// ---- checks -------------------------------------------------------------
const yawGap = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
const states = timeline.map((s) => s.enemies[3]?.state ?? '');
const yaws = timeline.map((s) => s.enemies[3]?.yaw ?? 0);
const turned = Math.max(...yaws.map((y) => yawGap(y, yawBefore)));
const leftIdle = states.some((s) => s !== 'idle');
const sawAtSomePoint = timeline.map((s) => s.enemies[3]?.sees ?? false);

const checks = {
  walkedBehindTarget: behind.blips[3] !== undefined && behind.blips[3].f < -5,
  aimedBackAtTarget: onTarget && Math.abs(hdgOf(aimed) - 180) < 30,
  roundLanded: hps.some((v) => v > 0 && v < 100),
  leftIdleAfterHit: leftIdle,
  actuallyTurned: turned > 30,
  // The body came around far enough to get eyes on the pilot. This is the
  // claim worth asserting: `enemy-back-probe` already shows that an untouched
  // grunt in the same position never sees the pilot, so a sighting here is
  // caused by the hit.
  acquiredPilotAfterHit: sawAtSomePoint.slice(0, 8).some(Boolean),
  noPageErrors: errors.length === 0,
};

const pass = Object.values(checks).every(Boolean);
console.log(
  JSON.stringify(
    {
      checks,
      pass,
      behindF: behind.blips[3]?.f ?? null,
      aimedHdg: hdgOf(aimed),
      yawBefore,
      hps,
      states,
      yaws,
      turnedDeg: turned,
      sawAtSomePoint,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
process.exit(pass ? 0 : 1);
