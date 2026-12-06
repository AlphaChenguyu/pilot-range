/** 亮带剖面采样：判断 emissive 边缘是否存在 bloom 外溢。 */
import { decodePng, lum as lumAt } from './png-lib.mjs';

const file = process.argv[2];
const x = Number(process.argv[3] ?? 0.5);
const img = decodePng(file);
const px = Math.round(img.width * (x <= 1 ? x : x));
console.log(`# ${file} ${img.width}x${img.height} ch=${img.channels} x=${px}`);
for (let y = 0; y < img.height; y += 1) {
  const i = (y * img.width + px) * img.channels;
  const [r, g, b] = [img.data[i], img.data[i + 1], img.data[i + 2]];
  const lum = Math.round(lumAt(img, px, y));
  if (lum > 60) console.log(`y=${y}\trgb(${r},${g},${b})\tlum=${lum}`);
}
