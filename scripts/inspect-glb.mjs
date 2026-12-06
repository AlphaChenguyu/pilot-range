/**
 * Reads the JSON chunk of a GLB and reports the bits the asset pipeline keys
 * on: skeleton count, whether their root nodes carry names, animations, and
 * unnamed node/mesh counts. Read-only.
 *
 * Usage: node scripts/inspect-glb.mjs <file.glb>
 */
import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (path === undefined) throw new Error('usage: node scripts/inspect-glb.mjs <file.glb>');

const buf = readFileSync(path);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB (bad magic)');

const version = buf.readUInt32LE(4);
let offset = 12;
let json = null;
while (offset < buf.length) {
  const length = buf.readUInt32LE(offset);
  const type = buf.readUInt32LE(offset + 4);
  const data = buf.subarray(offset + 8, offset + 8 + length);
  if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
  offset += 8 + length;
}
if (json === null) throw new Error('no JSON chunk');

const nodes = json.nodes ?? [];
const skins = json.skins ?? [];
const meshes = json.meshes ?? [];
const animations = json.animations ?? [];

const unnamedNodes = nodes.filter((n) => n.name === undefined).length;
const namedSamples = nodes.filter((n) => n.name !== undefined).slice(0, 6).map((n) => n.name);

const report = {
  version,
  generator: json.asset?.generator ?? null,
  counts: {
    nodes: nodes.length,
    unnamedNodes,
    meshes: meshes.length,
    skins: skins.length,
    animations: animations.length,
  },
  namedNodeSamples: namedSamples,
  skins: skins.map((skin, index) => {
    const roots = (skin.joints ?? []).filter((joint) => {
      return !(skin.joints ?? []).some((other) => (nodes[other]?.children ?? []).includes(joint));
    });
    return {
      index,
      name: skin.name ?? null,
      jointCount: (skin.joints ?? []).length,
      skeleton: skin.skeleton ?? null,
      skeletonNodeName: skin.skeleton === undefined ? null : (nodes[skin.skeleton]?.name ?? null),
      rootNodeNames: roots.map((r) => nodes[r]?.name ?? null),
      unnamedJoints: (skin.joints ?? []).filter((j) => (nodes[j]?.name ?? '') === '' || nodes[j]?.name === undefined).length,
    };
  }),
  animations: animations.map((clip, index) => ({
    index,
    name: clip.name ?? null,
    channels: (clip.channels ?? []).length,
  })),
  meshNames: meshes.map((m, i) => m.name ?? `(unnamed ${i})`),
  extensionsUsed: json.extensionsUsed ?? [],
};

console.log(JSON.stringify(report, null, 2));
