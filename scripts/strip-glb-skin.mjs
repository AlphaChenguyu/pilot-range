/**
 * Rewrites a GLB so it carries a single skin.
 *
 * The engine glTF importer derives every skeleton output key as the bare kind
 * (`items.push({ kind: "skeleton", sourceIndex })` with no name), so a source
 * with two skins always fails `ambiguous-source-key`. Soldier.glb ships a main
 * body skin plus a 2-joint visor skin; this drops the non-primary skins and the
 * nodes that reference them. Geometry, joints, inverse bind matrices and every
 * animation channel are untouched.
 *
 * Usage: node scripts/strip-glb-skin.mjs <in.glb> <out.glb> [keepIndex]
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [inPath, outPath, keepArg] = process.argv.slice(2);
if (inPath === undefined || outPath === undefined) {
  throw new Error('usage: node scripts/strip-glb-skin.mjs <in.glb> <out.glb> [keepIndex]');
}
const keep = keepArg === undefined ? 0 : Number(keepArg);

const buf = readFileSync(inPath);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB (bad magic)');

let offset = 12;
let json = null;
let bin = null;
while (offset < buf.length) {
  const length = buf.readUInt32LE(offset);
  const type = buf.readUInt32LE(offset + 4);
  const data = buf.subarray(offset + 8, offset + 8 + length);
  if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
  if (type === 0x004e4942) bin = data;
  offset += 8 + length;
}
if (json === null) throw new Error('no JSON chunk');

const skins = json.skins ?? [];
if (keep >= skins.length) throw new Error(`keepIndex ${keep} out of range (${skins.length} skins)`);

if (skins.length > 1) {
  // Remap skin indices: everything above the kept slot shifts down by the
  // number of dropped slots before it.
  const dropped = skins.map((_, i) => i).filter((i) => i !== keep);
  const remap = (value) => {
    if (value === keep) return 0;
    if (dropped.includes(value)) return undefined;
    return value - dropped.filter((d) => d < value).length;
  };

  const removedNodes = new Set();
  json.nodes = (json.nodes ?? []).filter((node, index) => {
    if (node.skin === undefined) return true;
    const next = remap(node.skin);
    if (next === undefined) {
      removedNodes.add(index);
      return false;
    }
    node.skin = next;
    return true;
  });

  if (removedNodes.size > 0) {
    // Every index that pointed into `nodes` must shift down past the removed
    // slots. Filtering alone is not enough: a child reference above a removed
    // slot would keep pointing one node too far and silently re-parent joints.
    const shift = (index) =>
      index - [...removedNodes].filter((removed) => removed < index).length;
    for (const node of json.nodes) {
      if (node.children !== undefined) {
        node.children = node.children
          .filter((c) => !removedNodes.has(c))
          .map(shift);
      }
    }
    for (const scene of json.scenes ?? []) {
      if (scene.nodes !== undefined) {
        scene.nodes = scene.nodes.filter((n) => !removedNodes.has(n)).map(shift);
      }
    }
    for (const skin of json.skins) {
      if ((skin.joints ?? []).some((j) => removedNodes.has(j))) {
        throw new Error('a removed node was also a joint; refusing to rewrite');
      }
      skin.joints = (skin.joints ?? []).map(shift);
      if (skin.skeleton !== undefined) {
        skin.skeleton = shift(skin.skeleton);
      }
    }
    for (const anim of json.animations ?? []) {
      for (const channel of anim.channels ?? []) {
        const target = channel.target?.node;
        if (target !== undefined) {
          channel.target.node = shift(target);
        }
      }
    }
  }

  json.skins = [skins[keep]];
}

// Re-emit: JSON chunk padded with spaces to 4 bytes, BIN chunk padded with zeros.
const jsonText = JSON.stringify(json);
const jsonBytes = Buffer.from(jsonText, 'utf8');
const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);

const chunks = [Buffer.alloc(8), jsonChunk];
chunks[0].writeUInt32LE(jsonChunk.length, 0);
chunks[0].writeUInt32LE(0x4e4f534a, 4);

if (bin !== null) {
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(binChunk.length, 0);
  header.writeUInt32LE(0x004e4942, 4);
  chunks.push(header, binChunk);
}

const body = Buffer.concat(chunks);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + body.length, 8);
writeFileSync(outPath, Buffer.concat([header, body]));

console.log(
  JSON.stringify(
    {
      out: outPath,
      skins: (json.skins ?? []).length,
      nodes: (json.nodes ?? []).length,
      removedNodes: (json.skins ?? []).length === 1 ? undefined : 'n/a',
      bytes: 12 + body.length,
    },
    null,
    2,
  ),
);
