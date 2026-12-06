/**
 * Recoil regression, measured in the real build through the HUD readout.
 *
 * What it proves, and why each assertion exists:
 *   - the first round of a burst is pinpoint (bloom 0),
 *   - the climb ACCUMULATES through a magazine (the shipped version decayed
 *     every frame and settled at 0.54 deg, i.e. spraying was free),
 *   - the climb never falls back while the trigger is still held,
 *   - bloom grows from pinpoint to a capped cone, and that cone is what the
 *     crosshair gap draws,
 *   - letting go returns the view to where the pilot was aiming and forgets the
 *     burst, so the next first round is pinpoint again,
 *   - a second magazine traces the same fixed pattern (learnable recoil).
 *
 * Read path: the realm publishes `up/side/sp` (degrees) into a hidden
 * `[data-part="recoil"]` node every HUD tick, and the crosshair exposes the gap
 * it derived from the cone. No screenshots are used for the numbers.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = resolve('.forgeax/smoke');
const errors = [];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(
  () => /\d/.test(document.getElementById('forgeax-fps')?.textContent ?? ''),
  undefined,
  { timeout: 90000 },
);
await page.waitForTimeout(1500);
await page.mouse.click(640, 360);
await page.waitForTimeout(1400);

const read = () =>
  page.evaluate(() => {
    const root = document.querySelector('#game-ui')?.querySelector('*')?.shadowRoot;
    const get = (k) => root?.querySelector(`[data-part="${k}"]`)?.textContent?.trim() ?? '';
    const crosshair = root?.querySelector('[data-part="crosshair"]');
    const gap = crosshair
      ? Number.parseFloat(crosshair.style.getPropertyValue('--ch-spread') || '0')
      : -1;
    const match = get('recoil').match(/up=(-?[\d.]+) side=(-?[\d.]+) sp=(-?[\d.]+)/);
    return {
      up: match ? Number(match[1]) : null,
      side: match ? Number(match[2]) : null,
      spread: match ? Number(match[3]) : null,
      gap,
      ammo: Number(get('ammo')) || 0,
    };
  });

const tap = async () => {
  await page.mouse.down();
  await page.waitForTimeout(50);
  await page.mouse.up();
};

/** Poll until the climb and the cone are gone. */
const settle = async (budgetMs = 1800) => {
  const started = Date.now();
  let last = await read();
  while (Date.now() - started < budgetMs) {
    await page.waitForTimeout(90);
    last = await read();
    if (last.up !== null && Math.abs(last.up) < 0.05 && (last.spread ?? 1) === 0) break;
  }
  return { last, elapsed: Date.now() - started };
};

const rested = await read();

// ---- A: the first round of a burst is pinpoint ---------------------------
const tapSamples = [];
await tap();
for (let i = 0; i < 5; i += 1) {
  await page.waitForTimeout(90);
  tapSamples.push(await read());
}
const tapPeak = Math.max(...tapSamples.map((s) => s.up ?? 0));
const settledAfterTap = await settle();

// ---- B: hold the trigger through the magazine ----------------------------
const samples = [];
await page.mouse.down();
for (let i = 0; i < 44; i += 1) {
  await page.waitForTimeout(65);
  samples.push(await read());
  if (i === 18) await page.screenshot({ path: resolve(outDir, 'recoil-burst.png') });
}
await page.mouse.up();

const live = [];
let previousAmmo = samples[0]?.ammo ?? 0;
for (const sample of samples) {
  // Stop at the last live round: once the magazine is dry the gun stops firing
  // and the climb starts falling back, which is not a recoil regression.
  if (sample.ammo === 0 || sample.ammo > previousAmmo) break;
  previousAmmo = sample.ammo;
  live.push(sample);
}
const fired = live.filter((s) => (s.up ?? 0) > 0.05);
const peakUp = fired.length > 0 ? Math.max(...fired.map((s) => s.up ?? 0)) : 0;
const peakSide = fired.length > 0 ? Math.max(...fired.map((s) => Math.abs(s.side ?? 0))) : 0;
const peakSpread = fired.length > 0 ? Math.max(...fired.map((s) => s.spread ?? 0)) : 0;
const peakGap = fired.length > 0 ? Math.max(...fired.map((s) => s.gap)) : 0;
// The magazine is drained when the readout actually hits 0. Differencing the
// first and last sample instead breaks as soon as the empty-magazine auto
// reload tops the gun up before the loop ends - which is what happens whenever
// the frame rate drops (a busy machine, or probes running in parallel).
const sawDry = samples.some((s) => s.ammo === 0);
const roundsFired = sawDry
  ? (samples[0]?.ammo ?? 0)
  : (samples[0]?.ammo ?? 0) - (samples[samples.length - 1]?.ammo ?? 0);

let monotonic = true;
for (let i = 1; i < fired.length; i += 1) {
  if ((fired[i].up ?? 0) < (fired[i - 1].up ?? 0) - 0.02) monotonic = false;
}

const afterBurst = await settle();

// ---- C: a second magazine must trace the same climb ----------------------
await page.keyboard.press('KeyR');
await page.waitForTimeout(2000);
const secondSamples = [];
await page.mouse.down();
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(65);
  secondSamples.push(await read());
  if ((secondSamples[secondSamples.length - 1]?.ammo ?? 0) === 0) break;
}
await page.mouse.up();
const secondPeak = Math.max(...secondSamples.map((s) => s.up ?? 0));
const secondSide = Math.max(...secondSamples.map((s) => Math.abs(s.side ?? 0)));

const report = {
  pageErrors: errors,
  rested,
  tapPeak,
  tapTrace: tapSamples.map((s) => `${s.up}/${s.side}/${s.spread}`),
  settledAfterTap: { up: settledAfterTap.last.up, spread: settledAfterTap.last.spread, ms: settledAfterTap.elapsed },
  roundsFired,
  drained: samples.some((s) => s.ammo === 0),
  peakUp,
  peakSide,
  peakSpread,
  peakGap,
  monotonic,
  recoveryMs: afterBurst.elapsed,
  settledUp: afterBurst.last.up,
  settledSpread: afterBurst.last.spread,
  secondPeak,
  secondSide,
  trace: fired.map((s) => `${s.ammo}:${s.up}/${s.side}/${s.spread}@${s.gap}px`),
};

const checks = {
  cleanStart: rested.up !== null && Math.abs(rested.up) < 0.05 && rested.spread === 0,
  firstRoundPinpoint: rested.spread === 0 && tapPeak > 0.15 && tapPeak < 0.45,
  tapSettles: settledAfterTap.last.up !== null && Math.abs(settledAfterTap.last.up) < 0.05,
  firedMagazine: roundsFired >= 25,
  // TF2 CAR territory: a magazine costs a couple of degrees, not seven.
  climbs: peakUp >= 2 && peakUp <= 3.2,
  noDecayWhileFiring: monotonic,
  patternIsBounded: peakSide <= 1.6,
  spreadGrows: peakSpread >= 0.45 && peakSpread <= 0.75,
  crosshairOpens: peakGap >= 3,
  recoversFast: Math.abs(afterBurst.last.up ?? 1) < 0.05 && afterBurst.elapsed <= 1500,
  coneClosed: (afterBurst.last.spread ?? 1) === 0,
  // Vertical climb is deterministic, so two magazines must land within a round
  // of each other; only the horizontal jitter is free.
  repeatable: Math.abs(secondPeak - peakUp) <= 0.6 && secondSide <= 1.6,
  noPageErrors: errors.length === 0,
};

const pass = Object.values(checks).every(Boolean);
if (!pass) {
  report.reason = !checks.firstRoundPinpoint
    ? `the first round climbed ${tapPeak} deg / started at ${rested.spread} deg of bloom`
    : !checks.firedMagazine
      ? 'the burst did not drain the magazine'
      : !checks.climbs
        ? `the magazine climbed ${peakUp} deg, expected 2-3.2`
        : !checks.noDecayWhileFiring
          ? 'the climb fell back while the trigger was still held'
          : !checks.spreadGrows
            ? `bloom reached ${peakSpread} deg, expected 0.45-0.75`
            : !checks.crosshairOpens
              ? 'the crosshair never opened'
              : !checks.recoversFast
                ? `the climb took ${afterBurst.elapsed} ms to settle`
                : !checks.repeatable
                  ? 'the second magazine did not trace the same pattern'
                  : 'one or more recoil checks failed';
}

await mkdir(outDir, { recursive: true });
await writeFile(
  resolve(outDir, 'recoil-probe.json'),
  JSON.stringify({ ...report, checks, pass }, null, 2),
);
console.log(
  JSON.stringify({
    pass,
    reason: report.reason,
    peakUp,
    peakSide,
    peakSpread,
    peakGap,
    roundsFired,
    ammoFirst: samples[0]?.ammo ?? null,
    ammoLast: samples[samples.length - 1]?.ammo ?? null,
    tapPeak,
    repeat: [peakUp, secondPeak],
    checks,
  }),
);
await browser.close();
process.exit(pass ? 0 : 1);
