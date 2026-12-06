/**
 * Source-engine texture (VTF) -> raw RGBA8 base64 module for the materials pack.
 *
 * Titanfall 2 ships its particle art as VTF: either DXT-compressed with an alpha
 * channel (spark sheets, spark textures) or plain 8-bit alpha (muzzle flash),
 * where the colour comes from a separate one-dimensional ramp texture that the
 * SpriteCard shader multiplies in. The engine here has no VTF or DXT support, so
 * this decodes at build time and bakes whatever the shader would have done into
 * ordinary RGBA8:
 *
 *   --ramp <vtf>     colour = ramp(alpha) instead of white (spritecard ramp)
 *   --premultiply    rgb *= alpha, which is what an additive blend needs when
 *                    the blend state uses srcFactor 'one'
 *   --crop x y w h   cut a single sprite out of an atlas, in source pixels
 *   --max N          box-filtered downscale so the longest side is N
 *
 * Usage:
 *   node scripts/import-vtf.mjs <in.vtf> <out.ts> <EXPORT_NAME> [options]
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/node_modules/x.js');
let UPNG;
try {
  UPNG = require('upng-js');
} catch {
  // The engine ships its own copy; resolve it by absolute path because this
  // require is anchored inside node_modules.
  UPNG = require(
    `${process.cwd().replace(/\\/g, '/')}/node_modules/.pnpm/@forgeax+engine@0.4.8/node_modules/@forgeax/engine/node_modules/upng-js/`,
  );
}

/** VTF ImageFormat values this tool understands. */
const FORMAT = {
  RGBA8888: 0,
  ABGR8888: 1,
  RGB888: 2,
  BGR888: 3,
  I8: 5,
  A8: 8,
  BGRA8888: 12,
  DXT1: 13,
  DXT5: 15,
  BGRX8888: 16,
  DXT1_ONEBITALPHA: 20,
};

const FORMAT_NAME = Object.fromEntries(Object.entries(FORMAT).map(([k, v]) => [v, k]));

function readHeader(buf) {
  if (buf.toString('ascii', 0, 4) !== 'VTF\0') throw new Error('not a VTF file');
  const major = buf.readUInt32LE(4);
  const minor = buf.readUInt32LE(8);
  const headerSize = buf.readUInt32LE(12);
  const width = buf.readUInt16LE(16);
  const height = buf.readUInt16LE(18);
  const frames = buf.readUInt16LE(24);
  const format = buf.readUInt32LE(52);
  const mipCount = buf.readUInt8(56);
  const lowResFormat = buf.readUInt32LE(57);
  return { major, minor, headerSize, width, height, frames, format, mipCount, lowResFormat };
}

/** Bytes one mip level of `format` occupies at w x h. */
function levelSize(format, w, h) {
  const px = Math.max(1, w) * Math.max(1, h);
  switch (format) {
    case FORMAT.DXT1:
    case FORMAT.DXT1_ONEBITALPHA:
      return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 8;
    case FORMAT.DXT5:
      return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 16;
    case FORMAT.A8:
    case FORMAT.I8:
      return px;
    case FORMAT.RGBA8888:
    case FORMAT.ABGR8888:
    case FORMAT.BGRA8888:
    case FORMAT.BGRX8888:
      return px * 4;
    case FORMAT.RGB888:
    case FORMAT.BGR888:
      return px * 3;
    default:
      return 0;
  }
}

/**
 * Locate the largest mip. VTF has no data pointer: the image data follows an
 * optional low-res thumbnail, so the reliable anchor is the file end - every
 * level of every frame is stored contiguously from there backwards.
 */
function mip0Offset(buf, header) {
  const { format, width, height, frames, mipCount, headerSize, lowResFormat } = header;
  let w = width;
  let h = height;
  const levels = [];
  for (let i = 0; i < mipCount; i += 1) {
    levels.push(levelSize(format, w, h));
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  const perFrame = levels.reduce((a, b) => a + b, 0);
  const imageBytes = perFrame * Math.max(1, frames);
  const lowResBytes =
    lowResFormat === 0xffffffff || lowResFormat === -1 ? 0 : levelSize(lowResFormat, 16, 16);
  const offset = buf.length - imageBytes;
  if (offset < headerSize) {
    throw new Error(`mip data not found (offset ${offset} < header ${headerSize})`);
  }
  void lowResBytes;
  return offset;
}

function decodeDxt1(buf, offset, w, h) {
  const out = new Uint8Array(w * h * 4);
  const blocksX = Math.ceil(w / 4);
  const blocksY = Math.ceil(h / 4);
  for (let by = 0; by < blocksY; by += 1) {
    for (let bx = 0; bx < blocksX; bx += 1) {
      const base = offset + (by * blocksX + bx) * 8;
      const c0 = buf.readUInt16LE(base);
      const c1 = buf.readUInt16LE(base + 2);
      const bits = buf.readUInt32LE(base + 4);
      const pal = [c0, c1, 0, 0].map((c, i) => {
        if (i >= 2) return null;
        return [
          ((c >> 11) & 0x1f) * (255 / 31),
          ((c >> 5) & 0x3f) * (255 / 63),
          (c & 0x1f) * (255 / 31),
          255,
        ];
      });
      if (c0 > c1) {
        pal[2] = [(pal[0][0] * 2 + pal[1][0]) / 3, (pal[0][1] * 2 + pal[1][1]) / 3, (pal[0][2] * 2 + pal[1][2]) / 3, 255];
        pal[3] = [(pal[1][0] * 2 + pal[0][0]) / 3, (pal[1][1] * 2 + pal[0][1]) / 3, (pal[1][2] * 2 + pal[0][2]) / 3, 255];
      } else {
        pal[2] = [(pal[0][0] + pal[1][0]) / 2, (pal[0][1] + pal[1][1]) / 2, (pal[0][2] + pal[1][2]) / 2, 255];
        pal[3] = [0, 0, 0, 0];
      }
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          const px = bx * 4 + x;
          const py = by * 4 + y;
          if (px >= w || py >= h) continue;
          const idx = (bits >> (2 * (y * 4 + x))) & 3;
          const c = pal[idx];
          const o = (py * w + px) * 4;
          out[o] = c[0];
          out[o + 1] = c[1];
          out[o + 2] = c[2];
          out[o + 3] = c[3];
        }
      }
    }
  }
  return out;
}

function decodeDxt5(buf, offset, w, h) {
  const out = new Uint8Array(w * h * 4);
  const blocksX = Math.ceil(w / 4);
  const blocksY = Math.ceil(h / 4);
  for (let by = 0; by < blocksY; by += 1) {
    for (let bx = 0; bx < blocksX; bx += 1) {
      const base = offset + (by * blocksX + bx) * 16;
      // Alpha: two endpoints + 16 3-bit indices.
      const a0 = buf[base];
      const a1 = buf[base + 1];
      const abits = [0, 0, 0];
      for (let i = 0; i < 6; i += 1) abits[Math.floor(i / 2)] |= buf[base + 2 + i] << (8 * (i % 2));
      const alut = new Uint8Array(8);
      alut[0] = a0;
      alut[1] = a1;
      if (a0 > a1) {
        for (let i = 1; i <= 6; i += 1) alut[i + 1] = ((7 - i) * a0 + i * a1) / 7;
      } else {
        for (let i = 1; i <= 4; i += 1) alut[i + 1] = ((5 - i) * a0 + i * a1) / 5;
        alut[6] = 0;
        alut[7] = 255;
      }
      const c0 = buf.readUInt16LE(base + 8);
      const c1 = buf.readUInt16LE(base + 10);
      const cbits = buf.readUInt32LE(base + 12);
      const pal = [c0, c1].map((c) => [
        ((c >> 11) & 0x1f) * (255 / 31),
        ((c >> 5) & 0x3f) * (255 / 63),
        (c & 0x1f) * (255 / 31),
      ]);
      const p2 = [(pal[0][0] * 2 + pal[1][0]) / 3, (pal[0][1] * 2 + pal[1][1]) / 3, (pal[0][2] * 2 + pal[1][2]) / 3];
      const p3 = [(pal[1][0] * 2 + pal[0][0]) / 3, (pal[1][1] * 2 + pal[0][1]) / 3, (pal[1][2] * 2 + pal[0][2]) / 3];
      const colors = [pal[0], pal[1], p2, p3];
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          const px = bx * 4 + x;
          const py = by * 4 + y;
          if (px >= w || py >= h) continue;
          const i = y * 4 + x;
          const c = colors[(cbits >> (2 * i)) & 3];
          const aBits = abits[Math.floor(i / 8)];
          const a = alut[(aBits >> ((i % 8) * 3)) & 7];
          const o = (py * w + px) * 4;
          out[o] = c[0];
          out[o + 1] = c[1];
          out[o + 2] = c[2];
          out[o + 3] = a;
        }
      }
    }
  }
  return out;
}

function decodeLinear(buf, offset, w, h, format) {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const s = offset + i * (format === FORMAT.RGB888 || format === FORMAT.BGR888 ? 3 : 4);
    const o = i * 4;
    if (format === FORMAT.A8) {
      out[o] = 255;
      out[o + 1] = 255;
      out[o + 2] = 255;
      out[o + 3] = buf[s];
    } else if (format === FORMAT.I8) {
      out[o] = out[o + 1] = out[o + 2] = buf[s];
      out[o + 3] = 255;
    } else if (format === FORMAT.RGBA8888) {
      out[o] = buf[s];
      out[o + 1] = buf[s + 1];
      out[o + 2] = buf[s + 2];
      out[o + 3] = buf[s + 3];
    } else if (format === FORMAT.ABGR8888) {
      out[o] = buf[s + 3];
      out[o + 1] = buf[s + 2];
      out[o + 2] = buf[s + 1];
      out[o + 3] = buf[s];
    } else if (format === FORMAT.BGRA8888) {
      out[o] = buf[s + 2];
      out[o + 1] = buf[s + 1];
      out[o + 2] = buf[s];
      out[o + 3] = buf[s + 3];
    } else if (format === FORMAT.BGRX8888) {
      out[o] = buf[s + 2];
      out[o + 1] = buf[s + 1];
      out[o + 2] = buf[s];
      out[o + 3] = 255;
    } else if (format === FORMAT.RGB888) {
      out[o] = buf[s];
      out[o + 1] = buf[s + 1];
      out[o + 2] = buf[s + 2];
      out[o + 3] = 255;
    } else if (format === FORMAT.BGR888) {
      out[o] = buf[s + 2];
      out[o + 1] = buf[s + 1];
      out[o + 2] = buf[s];
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Decode mip 0 to RGBA8. */
export function decodeVtf(file) {
  const buf = readFileSync(file);
  const header = readHeader(buf);
  const { width, height, format } = header;
  const offset = mip0Offset(buf, header);
  let rgba;
  if (format === FORMAT.DXT1 || format === FORMAT.DXT1_ONEBITALPHA) {
    rgba = decodeDxt1(buf, offset, width, height);
  } else if (format === FORMAT.DXT5) {
    rgba = decodeDxt5(buf, offset, width, height);
  } else if (levelSize(format, width, height) > 0) {
    rgba = decodeLinear(buf, offset, width, height, format);
  } else {
    throw new Error(`unsupported VTF format ${format} (${FORMAT_NAME[format] ?? '?'})`);
  }
  return { width, height, rgba, format, formatName: FORMAT_NAME[format] ?? String(format), header };
}

/** Box-filtered crop + downscale, in one pass over the source bytes. */
function resample(src, sw, sh, crop, outW, outH) {
  const out = new Uint8Array(outW * outH * 4);
  for (let y = 0; y < outH; y += 1) {
    const y0 = crop.y + Math.floor((y * crop.h) / outH);
    const y1 = Math.max(y0 + 1, crop.y + Math.floor(((y + 1) * crop.h) / outH));
    for (let x = 0; x < outW; x += 1) {
      const x0 = crop.x + Math.floor((x * crop.w) / outW);
      const x1 = Math.max(x0 + 1, crop.x + Math.floor(((x + 1) * crop.w) / outW));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * sw + sx) * 4;
          // Alpha-weighted averaging: averaging straight RGBA fades the edges of
          // a glow and turns the black background into grey haze.
          const w = src[i + 3];
          r += src[i] * w;
          g += src[i + 1] * w;
          b += src[i + 2] * w;
          a += w;
          n += 1;
        }
      }
      const o = (y * outW + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

function parseArgs(argv) {
  const out = { positional: [], options: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (key === 'premultiply') {
        out.options.multiply = true;
      } else if (key === 'profile' || next === undefined || next.startsWith('--')) {
        out.options[key] = true;
      } else {
        out.options[key] = next;
        i += 1;
      }
    } else {
      out.positional.push(arg);
    }
  }
  return out;
}

const { positional, options } = parseArgs(process.argv.slice(2));
const [inPath, outPath, exportName] = positional;
if (!inPath || !outPath || !exportName) {
  console.error(
    'usage: node scripts/import-vtf.mjs <in.vtf> <out.ts> <EXPORT_NAME> [--max N] [--crop x y w h] [--ramp ramp.vtf] [--premultiply] [--preview out.png]',
  );
  process.exit(2);
}

const source = decodeVtf(inPath);
let { width, height, rgba } = source;

// Atlas layout helper: alpha coverage per row/column makes the frame grid of a
// SpriteCard sheet visible without opening an image viewer.
if (options.profile !== undefined) {
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = 0; x < width; x += 1) sum += rgba[(y * width + x) * 4 + 3];
    rows.push(sum);
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = 0; y < height; y += 1) sum += rgba[(y * width + x) * 4 + 3];
    cols.push(sum);
  }
  const bands = (values) => {
    const out = [];
    let start = -1;
    for (let i = 0; i < values.length; i += 1) {
      const on = values[i] > 255 * 4;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        out.push([start, i - 1]);
        start = -1;
      }
    }
    if (start >= 0) out.push([start, values.length - 1]);
    return out;
  };
  console.log(JSON.stringify({ size: [width, height], rowBands: bands(rows), colBands: bands(cols) }));
  process.exit(0);
}

let crop = { x: 0, y: 0, w: width, h: height };
if (options.crop !== undefined) {
  const [cx, cy, cw, ch] = String(options.crop).split(',').map(Number);
  crop = { x: cx, y: cy, w: cw, h: ch };
}

let outW = crop.w;
let outH = crop.h;
if (options.max !== undefined) {
  const max = Number(options.max);
  // Also allowed to upscale: handy for eyeballing a 26 px atlas cell.
  const scale = max / Math.max(crop.w, crop.h);
  outW = Math.max(1, Math.round(crop.w * scale));
  outH = Math.max(1, Math.round(crop.h * scale));
}

let pixels = resample(rgba, width, height, crop, outW, outH);

// SpriteCard ramp: the VTF is alpha-only and the shader tints it by sampling a
// 1-D ramp at the sprite's luminance. Bake that tint into RGB so the runtime can
// use a plain unlit textured material.
if (options.ramp !== undefined) {
  const ramp = decodeVtf(String(options.ramp));
  const stops = ramp.width;
  const at = (t) => {
    const i = Math.min(stops - 1, Math.max(0, Math.round(t * (stops - 1)))) * 4;
    return [ramp.rgba[i], ramp.rgba[i + 1], ramp.rgba[i + 2]];
  };
  for (let i = 0; i < pixels.length; i += 4) {
    // A8 sources carry the sprite's shape; use their grey as the ramp lookup.
    const t = (pixels[i] === 255 ? pixels[i + 3] : pixels[i]) / 255;
    const c = at(t);
    pixels[i] = c[0];
    pixels[i + 1] = c[1];
    pixels[i + 2] = c[2];
  }
}

// Additive blending with srcFactor 'one' ignores alpha, so the colour has to be
// premultiplied or every pixel outside the sprite foots the whole quad.
if (options.multiply === true) {
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3] / 255;
    pixels[i] = Math.round(pixels[i] * a);
    pixels[i + 1] = Math.round(pixels[i + 1] * a);
    pixels[i + 2] = Math.round(pixels[i + 2] * a);
  }
}

if (options.preview !== undefined) {
  // Additive art is authored against black: compositing the preview keeps the
  // shape visible instead of white-on-white.
  const bg = options['preview-bg'] === undefined ? null : String(options['preview-bg']);
  if (bg !== null) {
    const hex = bg.replace('#', '');
    const base = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) || 0);
    for (let i = 0; i < pixels.length; i += 4) {
      const a = pixels[i + 3] / 255;
      for (let c = 0; c < 3; c += 1) {
        pixels[i + c] = Math.round(pixels[i + c] * a + base[c] * (1 - a));
      }
      pixels[i + 3] = 255;
    }
  }
  writeFileSync(String(options.preview), Buffer.from(UPNG.encode([pixels.buffer], outW, outH, 0)));
}

const b64 = Buffer.from(pixels).toString('base64');
const lines = [];
for (let i = 0; i < b64.length; i += 120) lines.push(`  '${b64.slice(i, i + 120)}'`);

const body = `/**
 * ${inPath.split(/[\\/]/).pop()} decoded from VTF (${source.width}x${source.height}, ${source.formatName})
 * to ${outW}x${outH} RGBA8${options.ramp === undefined ? '' : ', colour baked from the SpriteCard ramp'}${options.multiply === true ? ', premultiplied' : ''}.
 *
 * GENERATED by scripts/import-vtf.mjs — do not hand edit. The texture asset
 * wants raw rgba8 bytes, so they travel as base64 and are decoded once in
 * materials.pack.ts.
 */
export const ${exportName}_WIDTH = ${outW};
export const ${exportName}_HEIGHT = ${outH};
export const ${exportName}_B64 = [
${lines.join(',\n')},
].join('');
`;

writeFileSync(outPath, body, 'utf8');
console.log(
  JSON.stringify(
    {
      source: [source.width, source.height],
      format: source.formatName,
      crop,
      out: [outW, outH],
      bytes: pixels.length,
      b64: b64.length,
    },
    null,
    2,
  ),
);
