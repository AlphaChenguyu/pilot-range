/**
 * Navigation for the ground grunts: a baked Recast navmesh, queried through the
 * engine's navigation package.
 *
 * There is no pathfinding code in this project any more. `scripts/bake-nav-mesh.ts`
 * turns the authored level (`level.ts`) into triangles and hands them to
 * `bakeNavigationMesh`, which owns voxelisation, erosion by the agent radius,
 * convex-polygon decomposition and the A* + funnel search behind
 * `NavigationMesh.findPath`. This file is the thin adapter that speaks the
 * game's vocabulary — "is this spot standable", "give me the nearest standable
 * spot", "walk me there" — in terms of `project` and `findPath`.
 *
 * Re-run the bake whenever the level geometry changes; `NAV_MESH_DIGEST` makes
 * a stale bake detectable.
 */

import { createNavigationMesh, type NavigationMesh } from '@forgeax/engine/navigation';
import { NAV_MESH_ASSET } from './nav-mesh.data.ts';

/** The walkable surface plus the settings the bake used. */
export interface NavSurface {
  readonly mesh: NavigationMesh;
}

export interface NavPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * How far above the surface a query point is lifted.
 *
 * The mesh sits one voxel above the floor, so a query exactly on the walking
 * surface would make `project`'s distance meaningless. 0.15 m is well inside
 * the bake's 0.1 m voxel height and far below anything that reads as a step.
 */
const QUERY_LIFT = 0.15;

/**
 * How far the projected point may sit from the queried one and still count as
 * "standing on the mesh". Wide enough to absorb the voxel height difference and
 * float noise, far too narrow to accept a point inside a wall.
 */
const ON_SURFACE = 0.06;

/**
 * How far a path endpoint may be dragged onto the mesh. Deliberately below the
 * thinnest wall (0.8 m): a body shoved into masonry gets pulled back through the
 * face it came from, never teleported to the other side. The bake erodes by the
 * body radius on top of a 0.25 m voxel, so a body just inside a wall face can be
 * more than half a metre from the nearest polygon.
 */
const MAX_PROJECTION = 0.75;

/** Build (and validate) the runtime surface from the baked asset. */
export function buildNavSurface(): NavSurface {
  const mesh = createNavigationMesh(NAV_MESH_ASSET);
  if (!mesh.ok) {
    // A broken bake means every grunt would stand still. Fail at startup, where
    // the message names the real cause, rather than pathing into nothing.
    throw new Error(`navigation mesh rejected: ${mesh.error.code}`);
  }
  return { mesh: mesh.value };
}

/** Is this world point on the walkable surface? */
export function isWalkable(surface: NavSurface, x: number, y: number, z: number): boolean {
  const hit = surface.mesh.project([x, y + QUERY_LIFT, z], ON_SURFACE + 0.35);
  if (!hit.ok) return false;
  const [px, , pz] = hit.value.point;
  return Math.hypot(px - x, pz - z) <= ON_SURFACE;
}

/**
 * Nearest standable point to a world point.
 *
 * `maxRings` is kept in half-metre units from the grid days so callers that
 * tuned a search radius did not have to change: it is the same distance, now
 * answered by the engine's bounding volume hierarchy instead of a ring scan.
 */
export function nearestWalkable(
  surface: NavSurface,
  x: number,
  y: number,
  z: number,
  maxRings = 12,
): NavPoint | null {
  const range = Math.max(1, maxRings) * 0.5;
  const hit = surface.mesh.project([x, y + QUERY_LIFT, z], range + 0.3);
  if (!hit.ok) return null;
  const [px, py, pz] = hit.value.point;
  return { x: px, y: py, z: pz };
}

/**
 * Walkable route between two world points, in world space, excluding the start
 * (the first waypoint is where the body should head next).
 *
 * Both endpoints carry their own Y: the range has three walkable tiers (0, +3,
 * +4) plus a -2 trench, so a fixed query height would either miss the catwalk
 * or sample the floor underneath it. Passing the real feet height is what lets
 * Recast route a grunt up a ramp instead of walking into its side.
 *
 * Empty when the endpoints cannot be projected onto the mesh or no corridor
 * connects them. The engine already returns a funnel-pulled route, so the
 * points are corners, not grid cells.
 */
export function findPath(surface: NavSurface, from: NavPoint, to: NavPoint): NavPoint[] {
  const start = surface.mesh.project([from.x, from.y + QUERY_LIFT, from.z], MAX_PROJECTION);
  if (!start.ok) return [];
  const goal = surface.mesh.project([to.x, to.y + QUERY_LIFT, to.z], MAX_PROJECTION);
  if (!goal.ok) return [];
  const result = surface.mesh.findPath(start.value.point, goal.value.point, {
    maxProjection: MAX_PROJECTION,
  });
  if (!result.ok) return [];
  const points = result.value.points;
  const out: NavPoint[] = [];
  for (let i = 0; i < points.length; i += 3) {
    out.push({ x: points[i]!, y: points[i + 1]!, z: points[i + 2]! });
  }
  // The first point is the body's own projection; the follower starts there.
  if (out.length > 0) out.shift();
  return out;
}
