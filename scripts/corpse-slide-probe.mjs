/**
 * 尸体滑行探针：击杀后身体必须停在倒下的位置，不能沿剩余路点继续平移。
 *
 * 判定用像素：击杀瞬间身体是倒下（旋转），不算滑行。等倒下结束（1.5 s）后
 * 连取 3 帧，帧间亮度差就只剩「尸体还在动」这一种解释。取样限定 y 120..520
 * 的世界画面，避开 HUD 数字变化。
 *
 * 瞄准是闭环的：AI 默认开着（没有 AI 就没有路点，也就不会滑行），敌人会侧移，
 * 所以每发先读目标面板 —— 锁定才点射，面板消失即该目标倒下。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { decodePng, lum } from './png-lib.mjs';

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
await page.waitForTimeout(600);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const target = root?.querySelector('[data-part="target"]');
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    return { locked: target?.classList.contains('on') ?? false, name: get('target-name') };
  });

// AI 开着才有路点可"滑"。默认是 OFF，直接点面板按钮（比键盘更稳，
// 面板的按键绑定只在面板打开时生效）。
const aiOn = await page.evaluate(() => {
  const sr = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const btn = sr?.querySelector('[data-action="gm-enemy-ai"]');
  if (!btn) return false;
  const wasOff = (btn.textContent ?? '').trim().toUpperCase() === 'OFF';
  if (wasOff) btn.click();
  return wasOff;
});
await page.waitForTimeout(2500);

// 用雷达 blip 精确对准最近的目标：blip 是「右向、前向」的米数，
// yaw = atan2(right, forward)，再按 0.0022 rad/px 换成鼠标像素。
const SENS = 0.0022;
const aimAtNearest = async () => {
  const blip = await page.evaluate(() => {
    const sr = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const text = sr?.querySelector('[data-part="blips"]')?.textContent?.trim() ?? '';
    const pts = text.split(';').filter(Boolean).map((pair) => {
      const [r, f] = pair.split(',').map(Number);
      return { r, f };
    });
    if (pts.length === 0) return null;
    return pts.reduce((best, cur) => (cur.f < best.f ? cur : best));
  });
  if (!blip) return null;
  const yaw = Math.atan2(blip.r, blip.f);
  const pitch = Math.atan2(0.9 - 1.62, Math.hypot(blip.r, blip.f));
  await page.mouse.move(640, 360, { steps: 1 });
  await page.mouse.move(640 + yaw / SENS, 360 - pitch / SENS, { steps: 14 });
  await page.waitForTimeout(260);
  return blip;
};

let lockedOnce = false;
for (let i = 0; i < 12 && !lockedOnce; i += 1) {
  await aimAtNearest();
  const s = await read();
  if (s.locked) lockedOnce = true;
}

let killed = false;
for (let i = 0; i < 60; i += 1) {
  const s = await read();
  if (!s.locked) break;
  await page.mouse.down();
  await page.waitForTimeout(45);
  await page.mouse.up();
  await page.waitForTimeout(330);
  const after = await read();
  if (after.name && !after.locked) { killed = true; break; }
}

await page.waitForTimeout(1500);
const shots = [];
for (let i = 0; i < 3; i += 1) {
  const f = `${outDir}/corpse-${i}.png`;
  await page.screenshot({ path: f });
  shots.push(f);
  await page.waitForTimeout(700);
}

const imgs = shots.map(decodePng);
const a = imgs[0];
let worst = 0;
let changed = 0;
for (let y = 120; y < 520; y += 1) {
  for (let x = 0; x < a.width; x += 1) {
    let lo = 1e9;
    let hi = -1e9;
    for (const im of imgs) {
      const v = lum(im, x, y);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const d = hi - lo;
    if (d > worst) worst = d;
    if (d > 12) changed += 1;
  }
}

const checks = {
  aiEnabled: aiOn,
  lockedOnTarget: lockedOnce,
  killedSomething: killed,
  corpseSettled: worst <= 45 && changed < 250,
  noPageErrors: errors.length === 0,
};
console.log(JSON.stringify({ checks, pass: Object.values(checks).every(Boolean),
  worstDelta: Math.round(worst), changedPx: changed }, null, 0));
await browser.close();
