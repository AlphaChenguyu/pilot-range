/**
 * Bake the arena's navigation mesh from the authored level data.
 *
 * Run after any edit to `assets/gameplay/level.ts`:
 *
 *   ./node_modules/.bin/tsx scripts/bake-nav-mesh.ts
 *
 * Output: `assets/gameplay/nav-mesh.data.ts` (a plain constant, imported
 * synchronously by `nav.ts`). Recast owns the voxelisation, the erosion by the
 * agent radius and the convex-polygon decomposition — this file only feeds it
 * triangles: one box per authored `LevelBox`, and the curved wall approximated
 * by one thin box per 0.4 m chord (the same `CURVE_CHORD` the visual mesh and
 * the collider ring use, so the three cannot drift).
 */

import { writeFileSync } from 'node:fs';
import { createBoxGeometry } from '@forgeax/engine/geometry';
import { bakeNavigationMesh } from '@forgeax/engine/import/navigation-bake';
import type { MeshAsset } from '@forgeax/engine/types';
import { CURVE_CHORD, CURVED_WALLS, LEVEL_BOXES } from '../assets/gameplay/level.ts';
import { levelSignature } from '../assets/gameplay/nav-signature.ts';

/** Body radius the bake erodes the walkable surface by, and the capsule height. */
const AGENT_RADIUS = 0.4;
const AGENT_HEIGHT = 1.7;
/** Quarter-metre voxels: fine enough for a 0.4 m body, cheap enough to bake once. */
const CELL_SIZE = 0.25;
const CELL_HEIGHT = 0.1;
const MAX_STEP = 0.35;
const MAX_SLOPE_DEG = 50;

type Placed = { readonly mesh: MeshAsset; readonly world: number[] };

const T = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
/** Column-major translation * Y-rotation. */
const TRy = (x: number, y: number, z: number, a: number): number[] => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1];
};

/**
 * Column-major translation * quaternion rotation.
 *
 * Ramps are the reason this exists: the level authors a slope as a box plus a
 * `Ry * Rx` rotation, and Recast only sees the world matrix it is handed. Yaw
 * alone (the old `TRy`) would bake every ramp as a flat lid at its midpoint —
 * the surface the grunts are supposed to climb would simply not be there.
 */
const TQ = (
  x: number,
  y: number,
  z: number,
  [qx, qy, qz, qw]: readonly [number, number, number, number],
): number[] => {
  const xx = qx * qx;
  const yy = qy * qy;
  const zz = qz * qz;
  const xy = qx * qy;
  const xz = qx * qz;
  const yz = qy * qz;
  const wx = qw * qx;
  const wy = qw * qy;
  const wz = qw * qz;
  return [
    1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
    2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
    2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
    x, y, z, 1,
  ];
};

const geometry: Placed[] = [];

function placedBox(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  yaw = 0,
): void {
  const mesh = createBoxGeometry(hx * 2, hy * 2, hz * 2);
  if (!mesh.ok) throw new Error(`box geometry failed: ${mesh.error.message ?? 'unknown'}`);
  geometry.push({ mesh: mesh.value, world: yaw === 0 ? T(cx, cy, cz) : TRy(cx, cy, cz, yaw) });
}

function placedRotated(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  rotation: readonly [number, number, number, number],
): void {
  const mesh = createBoxGeometry(hx * 2, hy * 2, hz * 2);
  if (!mesh.ok) throw new Error(`box geometry failed: ${mesh.error.message ?? 'unknown'}`);
  geometry.push({ mesh: mesh.value, world: TQ(cx, cy, cz, rotation) });
}

for (const entry of LEVEL_BOXES) {
  if (entry.decor === true) continue;
  const [cx, cy, cz] = entry.center;
  const [hx, hy, hz] = entry.half;
  if (entry.rotation !== undefined) placedRotated(cx, cy, cz, hx, hy, hz, entry.rotation);
  else placedBox(cx, cy, cz, hx, hy, hz);
}

for (const wall of CURVED_WALLS) {
  const span = wall.a1 - wall.a0;
  const midR = (wall.innerR + wall.outerR) / 2;
  const thickness = wall.outerR - wall.innerR;
  const segments = Math.max(2, Math.ceil((midR * span) / CURVE_CHORD));
  const step = span / segments;
  for (let i = 0; i < segments; i += 1) {
    const a = wall.a0 + (i + 0.5) * step;
    const cx = wall.center[0] + Math.cos(a) * midR;
    const cz = wall.center[1] + Math.sin(a) * midR;
    // Chord length, plus 6% so neighbouring slabs overlap instead of leaving a
    // hairline gap when the arc is coarse.
    const chord = 2 * midR * Math.sin(step / 2) * 1.06;
    placedBox(cx, (wall.y0 + wall.y1) / 2, cz, chord / 2, (wall.y1 - wall.y0) / 2, thickness / 2, -a + Math.PI / 2);
  }
}

const baked = await bakeNavigationMesh({
  geometry,
  settings: {
    radius: AGENT_RADIUS,
    height: AGENT_HEIGHT,
    maxSlopeDeg: MAX_SLOPE_DEG,
    maxStep: MAX_STEP,
    cellSize: CELL_SIZE,
    cellHeight: CELL_HEIGHT,
  },
});

if (!baked.ok) {
  console.error('bake failed', JSON.stringify(baked.error, null, 2));
  process.exit(1);
}

const asset = baked.value;
const compact = {
  kind: asset.kind,
  version: asset.version,
  sourceDigest: asset.sourceDigest,
  settings: asset.settings,
  vertices: asset.vertices,
  polygons: asset.polygons,
};

const body = `/**
 * GENERATED FILE — do not edit by hand.
 *
 * Produced by \`scripts/bake-nav-mesh.ts\` from \`assets/gameplay/level.ts\`.
 * Re-run that script whenever the level geometry changes; \`nav.ts\` imports the
 * constant synchronously so nothing has to be loaded before the AI starts.
 *
 * ${geometry.length} placed source volumes -> ${asset.polygons.length} convex polygons,
 * ${asset.vertices.length / 3} vertices, digest ${asset.sourceDigest.slice(0, 16)}.
 */
import type { NavigationMeshAsset } from '@forgeax/engine/types';

export const NAV_MESH_DIGEST = '${asset.sourceDigest}';

/** Fingerprint of the level geometry this mesh was baked from. */
export const NAV_LEVEL_SIGNATURE = '${levelSignature()}';

export const NAV_MESH_ASSET: NavigationMeshAsset = ${JSON.stringify(compact)};
`;

writeFileSync(new URL('../assets/gameplay/nav-mesh.data.ts', import.meta.url), body, 'utf8');
console.log(
  `baked ${asset.polygons.length} polygons / ${asset.vertices.length / 3} vertices ` +
    `from ${geometry.length} volumes (digest ${asset.sourceDigest.slice(0, 16)})`,
);
