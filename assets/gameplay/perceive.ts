/**
 * Perception maths for the grunts: the view cone, how good a look it is, and
 * how long that look takes to turn into a contact.
 *
 * Pure on purpose. The cone is the one piece of AI a player can feel directly —
 * "I came from behind and he still spun and shot me" — so it is cheaper to
 * prove with a unit test than to argue about from a screenshot.
 */

/**
 * Is `to` inside a cone of half-angle `halfH` (horizontal) and `halfV`
 * (vertical) around the entity's facing at `from`?
 *
 * Facing is the engine's local -Z convention, which is what `enemyMuzzle` and
 * the dummy's yaw already use: forward = (-sin yaw, -cos yaw).
 */
export function inViewCone(
  yaw: number,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  halfH: number,
  halfV: number,
): boolean {
  const dx = (to[0] ?? 0) - (from[0] ?? 0);
  const dy = (to[1] ?? 0) - (from[1] ?? 0);
  const dz = (to[2] ?? 0) - (from[2] ?? 0);
  const flat = Math.hypot(dx, dz);
  // Standing inside the cone's apex: you are seen, there is no angle to test.
  if (flat < 1e-4) return true;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const cosH = (dx * fx + dz * fz) / flat;
  if (cosH < Math.cos(halfH)) return false;
  return Math.abs(Math.atan2(dy, flat)) <= halfV;
}

/**
 * How much of a look the dummy is getting, 0..1.
 *
 * `exposed` is how many of the pilot's sample points are clear of cover (0-3).
 * Distance discounts it: a full silhouette at 2 m is a contact, the same
 * silhouette at 40 m is a shape you have to stare at. Never returns 0 for an
 * exposed target — a distant body is still something to react to, just slowly.
 */
export function visibilityScore(exposed: number, distance: number, range: number): number {
  if (exposed <= 0) return 0;
  const cover = Math.min(1, exposed / 3);
  const near = Math.min(1, Math.max(0, distance) / Math.max(1e-4, range));
  const distanceFactor = 1 - 0.6 * near; // 1 point blank → 0.4 at max range
  return Math.max(0, Math.min(1, cover * distanceFactor));
}

/**
 * Seconds between "that looks like a person" and "engage".
 *
 * A full silhouette up close is the weapon's base reaction; a sliver at the far
 * edge of vision takes ~3.5x longer, which is the difference between walking
 * into a room and being shot, and peeking at a distant outline.
 */
export function acquireTime(score: number, base: number): number {
  const s = Math.max(0.05, Math.min(1, score));
  return base * (1 + (1 - s) * 2.5);
}
