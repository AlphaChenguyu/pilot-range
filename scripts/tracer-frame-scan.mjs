/**
 * Pick the frames that changed: with the camera parked, the only things moving
 * in the play area are a round in flight, a muzzle flash and the damage popups.
 * Ranking frames by how many pixels moved versus their neighbours finds the
 * moments a bullet was on screen without decoding anything by hand.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require2 = createRequire(
  process.cwd() +
    '/node_modules/.pnpm/@forgeax+engine@0.4.8/node_modules/@forgeax/engine/node_modules/upng-js/',
);
const UPNG = require2('upng-js');

const dir = resolve('.forgeax/smoke');
const alive = new Set(
  JSON.parse(readFileSync(resolve(dir, 'enemy-tracer-frames.json'), 'utf8'))
    .filter((f) => f.hp > 0)
    .map((f) => f.f),
);
const files = readdirSync(dir)
  .filter((f) => /^enemy-tracer-\d{3}\.png$/.test(f) && alive.has(f))
  .sort();

const load = (f) => {
  const png = UPNG.decode(readFileSync(resolve(dir, f)));
  const w = png.width;
  const h = png.height;
  const data = new Uint8Array(UPNG.toRGBA8(png)[0]);
  return { w, h, data };
};

const x0 = Math.floor(320);
const x1 = Math.floor(960);
const y0 = Math.floor(150);
const y1 = Math.floor(500);

const moved = (a, b) => {
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * a.w + x) * 4;
      const d =
        Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (d > 140) n += 1;
    }
  }
  return n;
};

const scores = [];
let paleWorst = { f: '', pale: 0 };
let prev = load(files[0]);
for (let i = 0; i < files.length; i += 1) {
  const cur = i === 0 ? prev : load(files[i]);
  if (i > 0) scores.push({ f: files[i], diff: moved(prev, cur) });
  // A round passing the eye used to draw a pale sheet across the view. Count
  // washed-out (all channels high, low saturation) pixels in the strip in front
  // of the gun; a streak is a couple of hundred, a slab is thousands.
  let pale = 0;
  for (let y = 330; y < 520; y += 1) {
    for (let x = 690; x < 1180; x += 1) {
      const j = (y * cur.w + x) * 4;
      const r = cur.data[j];
      const g = cur.data[j + 1];
      const b = cur.data[j + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (min > 190 && max - min < 40) pale += 1;
    }
  }
  if (pale > paleWorst.pale) paleWorst = { f: files[i], pale };
  prev = cur;
}
scores.sort((a, b) => b.diff - a.diff);
console.log(JSON.stringify({ top: scores.slice(0, 6), paleWorst, scanned: files.length }, null, 2));
