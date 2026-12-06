/**
 * Geometry of one outgoing-round tracer, kept pure so the "does it ever go
 * away?" question is unit-testable without a world.
 *
 * A tracer is the last `streak` metres of the trajectory: a head that flies at
 * the weapon's bullet speed and a tail that follows `streak` behind it. Both
 * keep advancing past the impact point; the streak only disappears once the
 * tail has cleared it.
 *
 * The regression this file exists for: deriving the tail from the *clamped*
 * head froze the streak at `dist - streak` the instant the round landed, so
 * every shot left a slab pinned to the wall forever.
 */
export interface TracerSpan {
  /** Head position along the ray, never past the impact. */
  readonly head: number;
  /** Tail position along the ray; keeps moving after the head lands. */
  readonly tail: number;
  /** Head reached the impact: the held spark may fire. */
  readonly arrived: boolean;
  /** Tail cleared the impact: the streak is gone and the slot is free. */
  readonly done: boolean;
}

export function tracerSpan(travelled: number, dist: number, streak: number): TracerSpan {
  const d = Math.max(0, dist);
  const t = Math.max(0, travelled);
  const s = Math.max(0, streak);
  const head = Math.min(t, d);
  // Advanced from `travelled`, NOT from `head`, and not clamped at `dist`
  // either: the tail has to be able to travel *past* the impact point or the
  // span can never finish. The streak is hidden in the same tick `done` flips.
  const tail = Math.max(t - s, 0);
  return { head, tail, arrived: t >= d, done: tail >= d };
}

/**
 * Shortest distance from a point to a segment, used to decide whether a round
 * is passing close enough to the eye that its box would smear across the whole
 * screen: a 2 m long streak one metre from the near plane reads as a pale sheet
 * rather than a bullet, so the streak is skipped while it is that close.
 */
export function pointSegmentDistance(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  // Degenerate segment: the closest point is the vertex itself.
  const t = lenSq > 1e-9 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / lenSq)) : 0;
  const dx = apx - abx * t;
  const dy = apy - aby * t;
  const dz = apz - abz * t;
  return Math.hypot(dx, dy, dz);
}
