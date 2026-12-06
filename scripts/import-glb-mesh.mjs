/**
 * glTF/GLB -> an interleaved mesh module the geometry pack can hand to
 * `meshFromInterleaved`.
 *
 * Why this exists: the project's only mesh importer takes OBJ, and a `.blend` or
 * `.fbx` needs Blender to reach it. glTF is a documented binary container, so a
 * free model can be dropped straight in with no DCC round trip.
 *
 * Only the first primitive of the named mesh is converted, and only
 * POSITION / NORMAL / TEXCOORD_0 / indices are read: the engine's mesh asset is
 * a static vertex buffer, so skin weights, joints and animation are dropped on
 * purpose. Authored units and axis stay as exported — the entity transform in
 * scene.pack.ts owns scale and orientation, exactly like the CAR SMG.
 *
 * Usage: node scripts/import-glb-mesh.mjs <input.glb> <meshName> <output.ts> <EXPORT_PREFIX>
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [, , inPath, meshName, outPath, prefix, cutArg] = process.argv;
if (!inPath || !meshName || !outPath || !prefix) {
  console.error('usage: node scripts/import-glb-mesh.mjs <input.glb> <meshName> <output.ts> <EXPORT_PREFIX> [cutZ]');
  process.exit(2);
}

const buf = readFileSync(inPath);
if (buf.toString('utf8', 0, 4) !== 'glTF') throw new Error('not a GLB: bad magic');
const total = buf.readUInt32LE(8);
let off = 12;
let json = null;
let bin = null;
while (off < total) {
  const len = buf.readUInt32LE(off);
  const type = buf.readUInt32LE(off + 4);
  const body = buf.subarray(off + 8, off + 8 + len);
  if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
  else if (type === 0x004e4942) bin = body;
  off += 8 + len;
}
if (!json || !bin) throw new Error('missing JSON or BIN chunk');

const doc = json;
const mesh = (doc.meshes ?? []).find((m) => m.name === meshName);
if (!mesh) throw new Error(`mesh "${meshName}" not found; have ${(doc.meshes ?? []).map((m) => m.name).join(', ')}`);
const prim = mesh.primitives[0];
if ((prim.mode ?? 4) !== 4) throw new Error(`primitive mode ${prim.mode} is not TRIANGLES`);

const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/** Read an accessor as a flat typed array, honouring byteStride. */
function readAccessor(index) {
  const acc = doc.accessors[index];
  const view = doc.bufferViews[acc.bufferView];
  const width = WIDE[acc.type];
  const stride = view.byteStride ?? width * SIZE[acc.componentType];
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  // DataView rather than a typed-array view: accessors are only guaranteed to
  // be aligned to their own component size, and a Uint16Array onto an odd byte
  // offset throws "invalid typed array length" instead of misreading.
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new COMP[acc.componentType](acc.count * width);
  for (let i = 0; i < acc.count; i += 1) {
    for (let c = 0; c < width; c += 1) {
      const at = base + i * stride + c * SIZE[acc.componentType];
      out[i * width + c] =
        acc.componentType === 5126 ? dv.getFloat32(at, true)
        : acc.componentType === 5123 ? dv.getUint16(at, true)
        : acc.componentType === 5125 ? dv.getUint32(at, true)
        : acc.componentType === 5121 ? dv.getUint8(at)
        : acc.componentType === 5122 ? dv.getInt16(at, true)
        : dv.getInt8(at);
    }
  }
  return { data: out, count: acc.count, width, acc };
}

const pos = readAccessor(prim.attributes.POSITION);
const nrm = prim.attributes.NORMAL !== undefined ? readAccessor(prim.attributes.NORMAL) : null;
const uv = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(prim.attributes.TEXCOORD_0) : null;
if (prim.indices === undefined) throw new Error('non-indexed primitive; this importer expects indices');
const idxAcc = doc.accessors[prim.indices];
const idx = readAccessor(prim.indices).data;

const perVertex = 8;
const verts = new Float32Array(pos.count * perVertex);
let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
for (let i = 0; i < pos.count; i += 1) {
  const px = pos.data[i * 3];
  const py = pos.data[i * 3 + 1];
  const pz = pos.data[i * 3 + 2];
  const nx = nrm ? nrm.data[i * 3] : 0;
  const ny = nrm ? nrm.data[i * 3 + 1] : 1;
  const nz = nrm ? nrm.data[i * 3 + 2] : 0;
  const u = uv ? uv.data[i * 2] : 0;
  const v = uv ? uv.data[i * 2 + 1] : 0;
  const o = i * perVertex;
  verts[o] = px; verts[o + 1] = py; verts[o + 2] = pz;
  verts[o + 3] = nx; verts[o + 4] = ny; verts[o + 5] = nz;
  verts[o + 6] = u; verts[o + 7] = v;
  if (px < minX) minX = px; if (px > maxX) maxX = px;
  if (py < minY) minY = py; if (py > maxY) maxY = py;
  if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
}

let indices = idxAcc.componentType === 5125 ? new Uint32Array(idx) : new Uint16Array(idx);

// Optional height cut, in the model's own units (this glTF is Z-up in cm).
// A first-person camera sits at 1.65 m, i.e. *inside* a 1.83 m figure's head, so
// anything above the neck renders as the inside of a skull pressed against the
// lens. Dropping those triangles leaves a body the pilot can look down at and a
// shadow that reads as a person, without a second render layer the engine
// cannot give us.
const cutZ = cutArg === undefined ? Number.POSITIVE_INFINITY : Number(cutArg);
if (Number.isFinite(cutZ)) {
  const kept = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    const top = Math.max(pos.data[a * 3 + 2], pos.data[b * 3 + 2], pos.data[c * 3 + 2]);
    if (top <= cutZ) kept.push(a, b, c);
  }
  const narrowed = indices.constructor === Uint32Array ? new Uint32Array(kept) : new Uint16Array(kept);
  console.log(JSON.stringify({ cutZ, trisBefore: indices.length / 3, trisAfter: kept.length / 3 }));
  indices = narrowed;
}
// Slice by element count, never by character count: a fixed-width regex splits
// numbers in half and silently grows the index buffer (measured: 35212 instead
// of 33558 entries, which then fails asset-parse).
const indexLines = [];
for (let i = 0; i < indices.length; i += 20) {
  indexLines.push('  ' + Array.from(indices.slice(i, i + 20)).join(', ') + ',');
}

const fmt = (v) => Math.round(v * 100000) / 100000;
const floats = Array.from(verts).map(fmt);
const lines = [];
for (let i = 0; i < floats.length; i += 16) lines.push('  ' + floats.slice(i, i + 16).join(', ') + ',');

const body = `/**
 * ${meshName} — GENERATED by scripts/import-glb-mesh.mjs from ${inPath.split(/[\\/]/).pop()}.
 * Do not hand edit.
 *
 * Layout per vertex: position xyz, normal xyz, uv — the same interleaved format
 * createMetreBoxGeometry emits. Authored units and axis are kept as exported;
 * the entity transform in scene.pack.ts owns scale and orientation.
 *
 * Vertices: ${pos.count}, triangles: ${indices.length / 3}
 * Bounds: x ${fmt(minX)}..${fmt(maxX)}  y ${fmt(minY)}..${fmt(maxY)}  z ${fmt(minZ)}..${fmt(maxZ)}
 */
export const ${prefix}_VERTEX_COUNT = ${pos.count};
export const ${prefix}_TRIANGLE_COUNT = ${indices.length / 3};
export const ${prefix}_BOUNDS = {
  min: [${fmt(minX)}, ${fmt(minY)}, ${fmt(minZ)}],
  max: [${fmt(maxX)}, ${fmt(maxY)}, ${fmt(maxZ)}],
} as const;
export const ${prefix}_VERTICES = new Float32Array([
${lines.join('\n')}
]);
export const ${prefix}_INDICES = new ${indices.constructor.name}([
${indexLines.join('\n')}
]);
`;

writeFileSync(outPath, body);
console.log(JSON.stringify({ mesh: meshName, verts: pos.count, tris: indices.length / 3, out: outPath }));
