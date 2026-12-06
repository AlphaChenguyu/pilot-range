/**
 * 一局（run 模式）骨架探针。
 *
 * 断言的是「阶段能不能走通」，不依赖瞄准和击杀：用 HUD 的 banner / blips /
 * enemy-states 三个既有镜像读状态，按 F2 开局，看第 1 波是否 4 个在场、
 * 靶场是否仍是 4 个、以及模式切换会不会把敌人留在场上（scale 0 的尸体）。
 */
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
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(2000);
await page.mouse.click(640, 360);
await page.waitForTimeout(1200);

const read = () =>
  page.evaluate(() => {
    const sr = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => sr?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const blips = get('blips').split(';').filter(Boolean).length;
    const states = get('enemy-states').split(',').filter(Boolean).length;
    const result = sr?.querySelector('[data-part="result"]');
    return {
      banner: get('banner'),
      blips,
      states,
      kits: get('enemy-kits'),
      wave: get('wave'),
      hp: Number(get('hp')) || 0,
      resultOn: result?.classList.contains('on') ?? false,
      resultTitle: get('result-title'),
      resultSub: get('result-sub'),
    };
  });

const sandbox = await read();

// F2 开局：第 1 波应当 4 个在场，横幅报 WAVE 1。
await page.keyboard.press('F2');
await page.waitForTimeout(900);
const wave1 = await read();

// 再按 F2 回靶场：必须回到 4 个、并且没有任何残留的波次横幅。
await page.keyboard.press('F2');
await page.waitForTimeout(900);
const backToSandbox = await read();

// ---- 清场 → 空档 → 下一波 ------------------------------------------------
// F3 是调试入口（见 gameplay.ts）：一波一波清掉，验证 3 s 空档和数量递增。
await page.keyboard.press('F2');
await page.waitForTimeout(900);
await page.keyboard.press('F3');
await page.waitForTimeout(120);
const gap1 = await read();
await page.waitForTimeout(3600);
const wave2 = await read();
await page.keyboard.press('F3');
await page.waitForTimeout(3600);
const wave3 = await read();
await page.keyboard.press('F3');
await page.waitForTimeout(400);
const victory = await read();

// ---- 失败 → 重试 ---------------------------------------------------------
// 回到靶场再开一局，然后用 F4 直接吃致命伤害。
await page.keyboard.press('F2');
await page.waitForTimeout(600);
await page.keyboard.press('F2');
await page.waitForTimeout(900);
await page.keyboard.press('F4');
await page.waitForTimeout(400);
const defeat = await read();

// RETRY：回到第 1 波、满血、4 个在场、结算卡消失。
const clicked = await page.evaluate(() => {
  const sr = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
  const btn = sr?.querySelector('[data-action="retry"]');
  if (!btn) return false;
  btn.click();
  return true;
});
await page.waitForTimeout(900);
const retried = await read();

const checks = {
  sandboxHasFour: sandbox.blips === 4 && sandbox.states === 4,
  sandboxWaveStripHidden: sandbox.wave === '',
  runWave1Banner: /WAVE 1/i.test(wave1.banner),
  runWave1HasFour: wave1.blips === 4 && wave1.states === 4,
  runWave1Strip: /WAVE 1\/3 · 4 LEFT/.test(wave1.wave),
  backToSandboxHasFour: backToSandbox.blips === 4 && backToSandbox.states === 4,
  backToSandboxStripHidden: backToSandbox.wave === '',
  gapBanner: /WAVE 1 CLEARED/i.test(gap1.banner),
  gapCountdown: /CLEARED · NEXT \d+s/.test(gap1.wave),
  wave2HasFive: wave2.blips === 5 && wave2.states === 5,
  wave2Strip: /WAVE 2\/3 · 5 LEFT/.test(wave2.wave),
  wave3HasSix: wave3.blips === 6 && wave3.states === 6,
  wave3Strip: /WAVE 3\/3 · 6 LEFT/.test(wave3.wave),
  victoryCard: victory.resultOn && victory.resultTitle === 'VICTORY',
  victorySubCleared: /ALL WAVES CLEARED/.test(victory.resultSub),
  defeatHpZero: defeat.hp === 0,
  defeatCard: defeat.resultOn && defeat.resultTitle === 'DEFEAT',
  retryClicked: clicked,
  retryClearsCard: retried.resultOn === false,
  retryWave1Fresh: retried.blips === 4 && retried.hp === 100 && /WAVE 1\/3 · 4 LEFT/.test(retried.wave),
  noPageErrors: errors.length === 0,
};
await page.screenshot({ path: `${outDir}/wave-probe.png` });
console.log(
  JSON.stringify(
    {
      checks,
      pass: Object.values(checks).every(Boolean),
      sandbox,
      wave1,
      backToSandbox,
      gap1,
      wave2,
      wave3,
      victory,
      defeat,
      retried,
    },
    null,
    0,
  ),
);
await browser.close();
