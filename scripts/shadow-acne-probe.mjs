/**
 * 阴影 acne（自阴影噪点）探针。
 *
 * 交界处随视角变化的闪烁，常见来源是 shadow map 自阴影：本应受光的面被自己
 * 的深度采样判成阴影，出现沿几何边界成片的碎点。它在静止画面里就已经存在，
 * 表现为**平坦受光面上的高频噪点**，所以用局部方差直接量。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { decodePng, lum } from './png-lib.mjs';

const require2 = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require2('playwright');
const outDir = resolve('.forgeax/smoke');
const patches = [
  { name: 'floor', x: 560, y: 560, w: 120, h: 60 },
  { name: 'wallRight', x: 1000, y: 300, w: 120, h: 80 },
  { name: 'wallLeft', x: 120, y: 300, w: 120, h: 80 },
  { name: 'cover', x: 320, y: 400, w: 120, h: 40 },
];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(process.argv[2] ?? 'http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(2500);
await page.mouse.click(640, 360);
await page.waitForTimeout(1500);
const file = `${outDir}/acne.png`;
await page.screenshot({ path: file });
await browser.close();

const img = decodePng(file);
const out = {};
for (const p of patches) {
  const vals = [];
  for (let y = p.y; y < p.y + p.h; y += 1) for (let x = p.x; x < p.x + p.w; x += 1) vals.push(lum(img, x, y));
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const varr = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  out[p.name] = { mean: +mean.toFixed(1), sd: +Math.sqrt(varr).toFixed(2) };
}
console.log(JSON.stringify(out));
