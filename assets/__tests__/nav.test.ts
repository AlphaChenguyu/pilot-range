import { describe, expect, it } from 'vitest';
import { NAV_LEVEL_SIGNATURE, NAV_MESH_DIGEST } from '../gameplay/nav-mesh.data.ts';
import { levelSignature } from '../gameplay/nav-signature.ts';
import {
  buildNavSurface,
  findPath,
  isWalkable,
  nearestWalkable,
  type NavPoint,
  type NavSurface,
} from '../gameplay/nav.ts';
import { LEVEL_BOXES } from '../gameplay/level.ts';
import { ENEMY_SPAWNS } from '../gameplay/combat.ts';

/**
 * The pathfinding itself lives in the engine now (`NavigationMesh.findPath`), so
 * these tests do not re-prove A* — they prove the *bake* still describes the
 * level the game actually ships, and that the adapter's vocabulary (walkable /
 * nearest / path) stays honest against it.
 *
 * The range is no longer flat: it has a -2 m trench, a +3 m catwalk and two
 * +4 m towers. Every "walkable" assertion below therefore carries a real Y —
 * probing at y=0 would happily report the floor *underneath* the catwalk.
 */
const surface: NavSurface = buildNavSurface();

const straight = (a: NavPoint, b: NavPoint) => Math.hypot(b.x - a.x, b.z - a.z);
const routeLength = (from: NavPoint, path: readonly NavPoint[]) =>
  path.reduce((sum, p, i) => sum + straight(i === 0 ? from : path[i - 1]!, p), 0);

/**
 * A path is only useful if a body can stand on every point of it.
 *
 * Deliberately looser than `isWalkable` on the horizontal: that predicate is a
 * *gameplay* check ("is this body inside a wall", 6 cm), while a waypoint is a
 * point Recast already put on its own polygon. Projecting a waypoint lifts it
 * 0.15 m, which can snap to the neighbouring polygon across a stair tread, and
 * the 6 cm rule then rejects a point that is perfectly fine to stand on.
 */
function expectEveryPointStandable(path: readonly NavPoint[]): void {
  expect(path.length).toBeGreaterThan(0);
  for (const p of path) {
    const hit = surface.mesh.project([p.x, p.y + 0.15, p.z], 0.5);
    expect(hit.ok, `off-mesh waypoint ${p.x},${p.y},${p.z}`).toBe(true);
    if (!hit.ok) continue;
    const [hx, , hz] = hit.value.point;
    expect(
      Math.hypot(hx - p.x, hz - p.z),
      `waypoint ${p.x},${p.y},${p.z} drifts off the mesh`,
    ).toBeLessThan(0.35);
  }
}

describe('baked navmesh', () => {
  it('is the asset the level was baked into', () => {
    // A level edit without a re-bake would silently keep the old corridors.
    expect(surface.mesh.sourceDigest).toBe(NAV_MESH_DIGEST);
  });

  it('was baked from the level currently on disk', () => {
    // This is the guard that catches "moved a wall, forgot to re-bake": the
    // signature is a fingerprint of the authored boxes, rotations and arcs.
    expect(levelSignature()).toBe(NAV_LEVEL_SIGNATURE);
  });

  it('keeps the shipped level populated enough to bake', () => {
    expect(LEVEL_BOXES.length).toBeGreaterThan(20);
  });

  it('walks every tier of the range at its own height', () => {
    // ground, trench floor, catwalk, centre tower, finale deck
    expect(isWalkable(surface, 0, 0, 12)).toBe(true);
    expect(isWalkable(surface, 10, -2, 0)).toBe(true);
    expect(isWalkable(surface, 11.5, 2.5, -12)).toBe(true);
    expect(isWalkable(surface, 0, 4, -12)).toBe(true);
    expect(isWalkable(surface, 0, 1, -22)).toBe(true);
  });

  it('does not mistake the floor under a platform for the platform', () => {
    // Directly beneath the catwalk there is floor, and under the tower there is
    // floor too — the bake has to keep both levels, not merge them.
    expect(isWalkable(surface, 11.5, 0, -12)).toBe(true);
    expect(isWalkable(surface, 0, 0, -13)).toBe(true);
    // ...but the tower's own body is solid at +3, between its base and its top.
    expect(isWalkable(surface, 0, 3, -12)).toBe(false);
  });

  it('keeps the trench open off the bridge and floor lower down', () => {
    // The 8 m bridge is the only ground crossing; either side of it is a hole.
    expect(isWalkable(surface, 0, 0, 0)).toBe(true);
    expect(isWalkable(surface, 10, 0, 0)).toBe(false);
    // Two metres lower there is a floor a fallen pilot can jump out of.
    expect(isWalkable(surface, 10, -2, 0)).toBe(true);
  });

  it('keeps the staging gate solid for a walking body', () => {
    expect(isWalkable(surface, 0, 0, 20)).toBe(false);
  });

  it('keeps the perimeter as solid and the arena floor open', () => {
    expect(isWalkable(surface, 0, 0, 27.8)).toBe(false); // south wall body
    expect(isWalkable(surface, 14.8, 0, 10)).toBe(false); // east wall body
    expect(isWalkable(surface, 0, 0, 10)).toBe(true);
  });
});

describe('findPath', () => {
  it('walks the open lane as a two-point route', () => {
    const path = findPath(surface, { x: 0, y: 0, z: 12 }, { x: 0, y: 0, z: 6 });
    expectEveryPointStandable(path);
    expect(path.at(-1)!.z).toBeCloseTo(6, 1);
  });

  it('climbs a tower by its stair, not by teleporting onto it', () => {
    const from = { x: 0, y: 0, z: 12 };
    const to = { x: -11, y: 4, z: 14 };
    const path = findPath(surface, from, to);
    expectEveryPointStandable(path);
    // The last waypoint has to be on the tower deck, and the route has to be
    // longer than the straight line because the ramp starts 8 m north.
    expect(path.at(-1)!.y).toBeGreaterThan(3.5);
    expect(routeLength(from, path)).toBeGreaterThan(straight(from, to) * 1.3);
  });

  it('reaches the +2.5 catwalk from the arena floor', () => {
    const path = findPath(surface, { x: 0, y: 0, z: -6 }, { x: 11.5, y: 2.5, z: -12 });
    expectEveryPointStandable(path);
    expect(path.at(-1)!.y).toBeGreaterThan(2.2);
  });

  it('crosses the trench and reaches the finale deck', () => {
    const path = findPath(surface, { x: 0, y: 0, z: 12 }, { x: 0, y: 1, z: -22 });
    expectEveryPointStandable(path);
    expect(path.at(-1)!.y).toBeGreaterThan(0.5);
  });

  it('returns nothing for a start and goal on the same spot', () => {
    expect(findPath(surface, { x: 0, y: 0, z: 12 }, { x: 0, y: 0, z: 12 })).toEqual([]);
  });

  it('returns nothing for an endpoint off the mesh far from any floor', () => {
    expect(findPath(surface, { x: 0, y: 0, z: 12 }, { x: 60, y: 0, z: 60 })).toEqual([]);
  });
});

describe('nearestWalkable', () => {
  it('snaps a point inside a pillar to nearby floor', () => {
    const snap = nearestWalkable(surface, -9, 0, -8);
    expect(snap).not.toBeNull();
    expect(isWalkable(surface, snap!.x, snap!.y, snap!.z)).toBe(true);
    expect(Math.hypot(snap!.x + 9, snap!.z + 8)).toBeLessThan(1.6);
  });

  it('leaves a point already on the floor where it is', () => {
    const snap = nearestWalkable(surface, 0.05, 0, 11.98);
    expect(snap!.x).toBeCloseTo(0.05, 1);
    expect(snap!.z).toBeCloseTo(11.98, 1);
  });

  it('returns null when nothing walkable is within range', () => {
    expect(nearestWalkable(surface, 40, 0, 40, 2)).toBeNull();
  });
});

describe('shipped range', () => {
  it('lets every spawned dummy stand on the mesh', () => {
    for (const spawn of ENEMY_SPAWNS) {
      expect(
        isWalkable(surface, spawn.feet[0], spawn.feet[1], spawn.feet[2]),
        `${spawn.name} is off-mesh at ${spawn.feet.join(',')}`,
      ).toBe(true);
    }
  });

  it('connects every dummy post to the finale without a teleport', () => {
    // Staging is deliberately sealed (that is what makes it safe), so the
    // connectivity proof uses the deepest point of the run instead.
    for (const spawn of ENEMY_SPAWNS) {
      const path = findPath(
        surface,
        { x: spawn.feet[0], y: spawn.feet[1], z: spawn.feet[2] },
        { x: 0, y: 1, z: -22 },
      );
      expect(path.length, `cannot reach the finale from ${spawn.name}`).toBeGreaterThan(0);
      expectEveryPointStandable(path);
    }
  });

  it('lets every dummy path a few metres from its post', () => {
    for (const spawn of ENEMY_SPAWNS) {
      const from = { x: spawn.feet[0], y: spawn.feet[1], z: spawn.feet[2] };
      const path = findPath(surface, from, { x: from.x, y: from.y, z: from.z - 3 });
      // Not every post has three metres of floor behind it (a tower deck is
      // 4 m wide), so an empty route is allowed; a route that drifts off the
      // mesh is not.
      if (path.length > 0) expectEveryPointStandable(path);
    }
  });
});
