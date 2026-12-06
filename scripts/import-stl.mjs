/**
 * Binary STL -> interleaved view-model mesh module (position + normal + uv).
 *
 * STL carries no UVs and no shared vertices: every triangle repeats its three
 * corners and a facet normal, which is 22k vertices for a 7.5k-triangle prop.
 * This welds corners, then averages normals only across faces whose normals
 * differ by less than `--smooth-angle` degrees, so curved surfaces shade
 * smoothly while the receiver's hard edges stay crisp.
 *
 * Usage:
 *   node scripts/import-stl.mjs <in.stl> <out.ts> <EXPORT_PREFIX> [options]
 *
 *   --smooth-angle N   crease angle for normal averaging (default 38; 0 = flat)
 *   --preview <png>    render XY / XZ / YZ silhouettes for orientation checks
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/node_modules/x.js');
let UPNG;
try {
  UPNG = require('upng-js');
} catch {
  UPNG = require(
    `${process.cwd().replace(/\\/g, '/')}/node_modules/.pnpm/@forgeax+engine@0.4.8/node_modules/@forgeax/engine/node_modules/upng-js/`,
  );
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const next = argv[i + 1];
      const key = arg.slice(2);
      if (next === undefined || next.startsWith('--')) {
        options[key] = true;
      } else {
        options[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

/** Read a binary STL into flat triangle corners (9 numbers per triangle). */
function readStl(file) {
  const buf = readFileSync(file);
  if (buf.toString('ascii', 0, 5) === 'solid' && buf.includes(0x66, 0, 'ascii') === false) {
    // ASCII STL is rare for these rips; fail loudly rather than half-parse.
    const head = buf.toString('ascii', 0, 200);
    if (head.includes('facet') && head.includes('vertex')) {
      throw new Error('ASCII STL is not supported; export binary');
    }
  }
  const count = buf.readUInt32LE(80);
  const expected = 84 + count * 50;
  if (buf.length !== expected) {
    throw new Error(`STL size mismatch: header says ${count} triangles (${expected} bytes), file is ${buf.length}`);
  }
  const positions = new Float32Array(count * 9);
  let off = 84;
  for (let t = 0; t < count; t += 1) {
    off += 12; // facet normal, recomputed from the winding below
    for (let v = 0; v < 3; v += 1) {
      positions[t * 9 + v * 3] = buf.readFloatLE(off);
      positions[t * 9 + v * 3 + 1] = buf.readFloatLE(off + 4);
      positions[t * 9 + v * 3 + 2] = buf.readFloatLE(off + 8);
      off += 12;
    }
    off += 2; // attribute byte count
  }
  return { positions, triangles: count };
}

function computeBounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      const p = positions[i + a];
      if (p < min[a]) min[a] = p;
      if (p > max[a]) max[a] = p;
    }
  }
  return { min, max };
}

/**
 * Weld corners and build shading groups. Returns interleaved position/normal
 * pairs per emitted vertex plus the triangle index list.
 */
function buildMesh(positions, triangleCount, smoothAngleDeg) {
  const cosLimit = Math.cos((smoothAngleDeg * Math.PI) / 180);
  const keyOf = (x, y, z) =>
    `${Math.round(x * 1e4)}:${Math.round(y * 1e4)}:${Math.round(z * 1e4)}`;

  // Unique positions.
  const positionIndex = new Map();
  const uniquePositions = [];
  const cornerVertex = new Uint32Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t += 1) {
    for (let v = 0; v < 3; v += 1) {
      const base = t * 9 + v * 3;
      const key = keyOf(positions[base], positions[base + 1], positions[base + 2]);
      let index = positionIndex.get(key);
      if (index === undefined) {
        index = uniquePositions.length / 3;
        positionIndex.set(key, index);
        uniquePositions.push(positions[base], positions[base + 1], positions[base + 2]);
      }
      cornerVertex[t * 3 + v] = index;
    }
  }

  // Face normals from the winding (STL facet normals are not always reliable).
  const faceNormals = new Float64Array(triangleCount * 3);
  const faceArea = new Float64Array(triangleCount);
  for (let t = 0; t < triangleCount; t += 1) {
    const a = (cornerVertex[t * 3] ?? 0) * 3;
    const b = (cornerVertex[t * 3 + 1] ?? 0) * 3;
    const c = (cornerVertex[t * 3 + 2] ?? 0) * 3;
    const abx = uniquePositions[b] - uniquePositions[a];
    const aby = uniquePositions[b + 1] - uniquePositions[a + 1];
    const abz = uniquePositions[b + 2] - uniquePositions[a + 2];
    const acx = uniquePositions[c] - uniquePositions[a];
    const acy = uniquePositions[c + 1] - uniquePositions[a + 1];
    const acz = uniquePositions[c + 2] - uniquePositions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    faceNormals[t * 3] = nx / len;
    faceNormals[t * 3 + 1] = ny / len;
    faceNormals[t * 3 + 2] = nz / len;
    faceArea[t] = len / 2;
  }

  // Faces per unique position.
  const facesAt = Array.from({ length: uniquePositions.length / 3 }, () => []);
  for (let t = 0; t < triangleCount; t += 1) {
    for (let v = 0; v < 3; v += 1) facesAt[cornerVertex[t * 3 + v] ?? 0].push(t);
  }

  const outVertices = [];
  const outIndices = new Uint32Array(triangleCount * 3);
  // (position, cluster, projection axis) -> emitted vertex index, so a shared
  // corner is emitted once per smoothing group instead of once per triangle.
  const clusterVertex = new Map();
  // Planar UVs: STL has none, and the engine derives tangents from UVs, so an
  // all-zero UV would make every tangent degenerate and fail the mesh build.
  // Project each face along its dominant normal axis, in model units scaled to
  // roughly 0..1 — enough for a valid tangent frame, and a sane base if the
  // propeller is ever textured.
  const uvScale = 1 / 200;
  for (let t = 0; t < triangleCount; t += 1) {
    const fnx = Math.abs(faceNormals[t * 3] ?? 0);
    const fny = Math.abs(faceNormals[t * 3 + 1] ?? 0);
    const fnz = Math.abs(faceNormals[t * 3 + 2] ?? 0);
    const axis = fnx >= fny && fnx >= fnz ? 0 : fny >= fnz ? 1 : 2;
    for (let v = 0; v < 3; v += 1) {
      const pos = cornerVertex[t * 3 + v] ?? 0;
      const nx = faceNormals[t * 3] ?? 0;
      const ny = faceNormals[t * 3 + 1] ?? 0;
      const nz = faceNormals[t * 3 + 2] ?? 0;

      // Greedy cluster: sum every incident face that is within the crease
      // angle of this one, so a smooth cylinder shares one normal while a hard
      // edge splits into two.
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let key = `${pos}:`;
      for (const other of facesAt[pos]) {
        const ox = faceNormals[other * 3] ?? 0;
        const oy = faceNormals[other * 3 + 1] ?? 0;
        const oz = faceNormals[other * 3 + 2] ?? 0;
        if (nx * ox + ny * oy + nz * oz < cosLimit) continue;
        const w = faceArea[other] ?? 1;
        sx += ox * w;
        sy += oy * w;
        sz += oz * w;
      }
      const len = Math.hypot(sx, sy, sz);
      if (len < 1e-9) {
        sx = nx;
        sy = ny;
        sz = nz;
      } else {
        sx /= len;
        sy /= len;
        sz /= len;
      }
      // Round the normal into the key so numerically-equal groups merge, and
      // keep the projection axis in the key so a shared corner that is smoothed
      // across two differently-projected faces still gets a usable UV triangle.
      key += `${Math.round(sx * 1000)}:${Math.round(sy * 1000)}:${Math.round(sz * 1000)}:${axis}`;
      let emitted = clusterVertex.get(key);
      if (emitted === undefined) {
        emitted = outVertices.length / 8;
        clusterVertex.set(key, emitted);
        const px = uniquePositions[pos * 3] ?? 0;
        const py = uniquePositions[pos * 3 + 1] ?? 0;
        const pz = uniquePositions[pos * 3 + 2] ?? 0;
        const u = axis === 0 ? pz : px;
        const w = axis === 1 ? pz : py;
        outVertices.push(
          px,
          py,
          pz,
          sx,
          sy,
          sz,
          u * uvScale + 0.5,
          w * uvScale + 0.5,
        );
      }
      outIndices[t * 3 + v] = emitted;
    }
  }
  return { vertices: outVertices, indices: outIndices };
}

/** Orthographic silhouettes, so the barrel axis and up axis are visible. */
function renderPreview(positions, bounds) {
  const size = 200;
  const views = [
    { name: 'XY', a: 0, b: 1 },
    { name: 'XZ', a: 0, b: 2 },
    { name: 'YZ', a: 1, b: 2 },
  ];
  const sheet = new Uint8Array(size * 3 * size * 4).fill(24);
  views.forEach((view, plane) => {
    const spanA = bounds.max[view.a] - bounds.min[view.a] || 1;
    const spanB = bounds.max[view.b] - bounds.min[view.b] || 1;
    const scale = Math.min(size / spanA, size / spanB) * 0.92;
    const project = (i) => {
      const a = (positions[i + view.a] - bounds.min[view.a]) * scale;
      const b = (positions[i + view.b] - bounds.min[view.b]) * scale;
      return [
        Math.round(plane * size + a + (size - spanA * scale) / 2),
        Math.round(size - 4 - b - (size - spanB * scale) / 2),
      ];
    };
    for (let t = 0; t < positions.length / 9; t += 1) {
      const p0 = project(t * 9);
      const p1 = project(t * 9 + 3);
      const p2 = project(t * 9 + 6);
      // Barycentric fill of the three projected corners.
      const minX = Math.max(plane * size, Math.min(p0[0], p1[0], p2[0]));
      const maxX = Math.min(plane * size + size - 1, Math.max(p0[0], p1[0], p2[0]));
      const minY = Math.max(0, Math.min(p0[1], p1[1], p2[1]));
      const maxY = Math.min(size - 1, Math.max(p0[1], p1[1], p2[1]));
      const den = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
      if (Math.abs(den) < 1e-6) continue;
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const l0 = ((p1[1] - p2[1]) * (x - p2[0]) + (p2[0] - p1[0]) * (y - p2[1])) / den;
          const l1 = ((p2[1] - p0[1]) * (x - p2[0]) + (p0[0] - p2[0]) * (y - p2[1])) / den;
          const l2 = 1 - l0 - l1;
          if (l0 < 0 || l1 < 0 || l2 < 0) continue;
          const o = (y * size * 3 + x) * 4;
          sheet[o] = 210;
          sheet[o + 1] = 214;
          sheet[o + 2] = 220;
          sheet[o + 3] = 255;
        }
      }
    }
  });
  return { data: sheet, width: size * 3, height: size };
}

const { positional, options } = parseArgs(process.argv.slice(2));
const [inPath, outPath, prefix] = positional;
if (!inPath || !outPath || !prefix) {
  console.error('usage: node scripts/import-stl.mjs <in.stl> <out.ts> <EXPORT_PREFIX> [--smooth-angle N] [--preview out.png]');
  process.exit(2);
}

const smoothAngle = options['smooth-angle'] === undefined ? 38 : Number(options['smooth-angle']);
const { positions, triangles } = readStl(inPath);
const bounds = computeBounds(positions);
const mesh = buildMesh(positions, triangles, smoothAngle);

if (options.preview !== undefined) {
  const preview = renderPreview(positions, bounds);
  writeFileSync(String(options.preview), Buffer.from(UPNG.encode([preview.data.buffer], preview.width, preview.height, 0)));
}

const verts = mesh.vertices;
const floats = [];
for (let i = 0; i < verts.length; i += 1) floats.push(Number(verts[i].toFixed(5)));
const lines = [];
for (let i = 0; i < floats.length; i += 16) lines.push(`  ${floats.slice(i, i + 16).join(', ')},`);
const idx = Array.from(mesh.indices);
const idxLines = [];
for (let i = 0; i < idx.length; i += 24) idxLines.push(`  ${idx.slice(i, i + 24).join(', ')},`);

const fmt = (n) => Number(n.toFixed(5));
const body = `/**
 * ${inPath.split(/[\\/]/).pop()} — decoded from binary STL and welded.
 *
 * GENERATED by scripts/import-stl.mjs — do not hand edit. Layout per vertex:
 * position xyz, normal xyz, uv (unused: the source has no UVs and the prop is
 * drawn with a flat material), matching the interleaved format the other
 * view-model meshes use. Authored units are kept as exported; scene.pack.ts
 * owns scale and orientation.
 *
 * Source triangles: ${triangles}, emitted vertices: ${verts.length / 8}
 * (crease angle ${smoothAngle}deg)
 * Bounds: x ${fmt(bounds.min[0])}..${fmt(bounds.max[0])}  y ${fmt(bounds.min[1])}..${fmt(bounds.max[1])}  z ${fmt(bounds.min[2])}..${fmt(bounds.max[2])}
 */
export const ${prefix}_VERTEX_COUNT = ${verts.length / 8};
export const ${prefix}_TRIANGLE_COUNT = ${triangles};
/** Authored-space bounds, so the view-model transform can be derived not guessed. */
export const ${prefix}_BOUNDS = {
  min: [${fmt(bounds.min[0])}, ${fmt(bounds.min[1])}, ${fmt(bounds.min[2])}],
  max: [${fmt(bounds.max[0])}, ${fmt(bounds.max[1])}, ${fmt(bounds.max[2])}],
} as const;
export const ${prefix}_VERTICES = new Float32Array([
${lines.join('\n')}
]);
export const ${prefix}_INDICES = new Uint32Array([
${idxLines.join('\n')}
]);
`;

writeFileSync(outPath, body, 'utf8');
console.log(
  JSON.stringify(
    {
      triangles,
      vertices: verts.length / 8,
      bounds: {
        min: bounds.min.map(fmt),
        max: bounds.max.map(fmt),
        size: [0, 1, 2].map((i) => fmt(bounds.max[i] - bounds.min[i])),
      },
      smoothAngle,
      bytes: body.length,
    },
    null,
    2,
  ),
);
