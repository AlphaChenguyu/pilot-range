/**
 * 共面闪烁（z-fighting）探针。
 *
 * 灰盒的描边条内表面与方块表面落在**同一平面**上时，深度值相等，像素会随相机
 * 亚像素移动在两者之间跳变 —— 肉眼看到的就是"建筑交界处一条条在闪"。
 *
 * 判定：相机只挪 1 px（约 0.002 rad，画面位移不足 1 px），此时大面积运动带来的
 * 差异很小，能量集中在共面处。统计跨帧亮度差 > 45 的像素占比，超过阈值即失败。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { decodePng, lum } from './png-lib.mjs';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');

/** 允许的闪烁像素占比。实测：4 cm 描边 0.075%，7 cm 0.118%，10 cm 0.004%。 */
const MAX_SHARE = 0.03;
const outDir = resolve('.forgeax/smoke');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
// 等引擎真的出第一帧：加载页是纯黑，拿它做差异统计毫无意义。
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(2500);
await page.mouse.click(640, 360);
await page.waitForTimeout(1500);

// AI 保持关闭：敌人走动会污染差异统计。
const files = [];
for (let i = 0; i < 6; i += 1) {
  const f = `${outDir}/zfight-${i}.png`;
  await page.screenshot({ path: f });
  files.push(f);
  await page.mouse.move(640 + i + 1, 360, { steps: 2 });
  await page.waitForTimeout(240);
}

const imgs = files.map(decodePng);
const a = imgs[0];
// 共面闪烁的特征是「来回跳」：同一像素在多帧间反复亮→暗→亮。
// 正常的边缘移动是单调过渡，不会来回翻转。
let hot = 0;
const hotCols = {};
const hotRows = {};
let worst = 0;
for (let y = 0; y < a.height; y += 1) {
  for (let x = 0; x < a.width; x += 1) {
    const v = imgs.map((im) => lum(im, x, y));
    let flips = 0;
    let amp = 0;
    let lastSign = 0;
    for (let i = 1; i < v.length; i += 1) {
      const d = v[i] - v[i - 1];
      if (Math.abs(d) > 12) {
        const sign = Math.sign(d);
        if (lastSign !== 0 && sign !== lastSign) flips += 1;
        lastSign = sign;
        amp = Math.max(amp, Math.abs(d));
      }
    }
    if (flips >= 2 && amp > 25) {
      hot += 1;
      if (amp > worst) worst = amp;
      hotCols[x] = (hotCols[x] ?? 0) + 1;
      hotRows[y] = (hotRows[y] ?? 0) + 1;
    }
  }
}

const share = (hot / (a.width * a.height)) * 100;
const checks = {
  flickerUnderBudget: share <= MAX_SHARE,
  noPageErrors: errors.length === 0,
};
console.log(
  JSON.stringify({
    checks,
    pass: Object.values(checks).every(Boolean),
    hotPixels: hot,
    sharePct: +share.toFixed(3),
    budgetPct: MAX_SHARE,
    worstDelta: Math.round(worst),
    topCols: Object.entries(hotCols).sort((m, n) => n[1] - m[1]).slice(0, 8),
    topRows: Object.entries(hotRows).sort((m, n) => n[1] - m[1]).slice(0, 8),
  }),
);
await browser.close();
