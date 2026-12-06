/**
 * A cheap, deterministic fingerprint of the authored level geometry.
 *
 * The navmesh is baked offline (`scripts/bake-nav-mesh.ts`), so a level edit
 * that nobody re-bakes leaves the AI walking the *old* corridors — silently.
 * The bake stamps this signature into `nav-mesh.data.ts`; the nav tests
 * recompute it from `level.ts` and fail when the two disagree.
 *
 * Deliberately not a crypto hash: this only has to detect a difference, and it
 * must run identically in the Worker, in vitest and under tsx.
 */

import { CURVED_WALLS, LEVEL_BOXES } from './level.ts';

/** Fixed decimal places: far below any authored dimension, far above float noise. */
const PLACES = 4;

const n = (value: number): string => value.toFixed(PLACES);

export function levelSignature(): string {
  const parts: string[] = [];
  for (const box of LEVEL_BOXES) {
    // Decor never reaches the bake, so it must not invalidate one either.
    if (box.decor === true) continue;
    parts.push(`b:${box.key}`);
    parts.push(box.center.map(n).join(','));
    parts.push(box.half.map(n).join(','));
    if (box.rotation !== undefined) parts.push(box.rotation.map(n).join(','));
  }
  for (const wall of CURVED_WALLS) {
    parts.push(`c:${wall.key}`);
    parts.push(`${n(wall.center[0])},${n(wall.center[1])}`);
    parts.push(`${n(wall.innerR)},${n(wall.outerR)},${n(wall.y0)},${n(wall.y1)}`);
    parts.push(`${n(wall.a0)},${n(wall.a1)}`);
  }
  // FNV-1a over the canonical string: stable, short, no dependency.
  let hash = 0x811c9dc5;
  const text = parts.join('|');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}:${parts.length}`;
}
