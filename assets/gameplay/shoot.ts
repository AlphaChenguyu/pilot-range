/**
 * One shot, one resolver — shared by the player's gun and enemy fire.
 *
 * The rules for "what did this round hit" live here and nowhere else: level
 * geometry first, then every candidate target, nearest surface wins, and a
 * target behind a wall never eats the round. The player passes the dummies as
 * candidates; an enemy passes the pilot. Damage is not decided here: the
 * caller feeds the zone into `roundDamage(spec, base, head)`, so both sides
 * read the same weapon table.
 */
import { raycastEnemy, rayPilot, type HitZone } from './combat.ts';
import { raycastLevel } from './level.ts';

export type Vec3 = readonly [number, number, number];

/**
 * A ray-testable participant. `dummy` uses feet + yaw in the dummy's local
 * frame; `pilot` uses the camera point (the eye) and its own sphere stack.
 */
export type ShotTarget =
  | { readonly kind: 'dummy'; readonly feet: Vec3; readonly yaw: number; readonly scale?: number }
  | { readonly kind: 'pilot'; readonly camera: Vec3 };

export interface ShotOutcome {
  /** Index into the candidate list, or -1 when the round stopped on geometry. */
  readonly targetIndex: number;
  readonly distance: number;
  readonly point: Vec3;
  /** Surface normal — only meaningful for a level hit (0 for a body hit). */
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly zone: HitZone;
}

/** Longest round the range can carry; the arena is ~50 m across. */
export const SHOT_RANGE = 300;

export function resolveShot(
  origin: Vec3,
  direction: Vec3,
  targets: readonly ShotTarget[],
  maxDistance = SHOT_RANGE,
): ShotOutcome | null {
  // Normalise: callers hand in directions from different places (camera basis,
  // muzzle -> aim point) and every distance below assumes unit length.
  const len = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  const dir: Vec3 = [direction[0] / len, direction[1] / len, direction[2] / len];

  const level = raycastLevel(origin, dir, maxDistance);
  let best: ShotOutcome | null =
    level === null
      ? null
      : {
          targetIndex: -1,
          distance: level.distance,
          point: level.point,
          nx: level.nx,
          ny: level.ny,
          nz: level.nz,
          zone: 'body',
        };

  targets.forEach((target, index) => {
    const hit =
      target.kind === 'dummy'
        ? raycastEnemy(origin, dir, target.feet, target.yaw, maxDistance, target.scale ?? 1)
        : rayPilot(origin, dir, target.camera, maxDistance);
    if (hit === null) return;
    if (best !== null && hit.distance >= best.distance) return;
    best = {
      targetIndex: index,
      distance: hit.distance,
      point: hit.point,
      nx: 0,
      ny: 0,
      nz: 0,
      zone: hit.zone,
    };
  });

  return best;
}
