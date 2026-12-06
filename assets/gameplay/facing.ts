/**
 * Where an enemy body points, and how fast it may turn to get there.
 *
 * This lives apart from the AI loop because the rule that matters is a
 * one-liner with a nasty failure mode: an enemy that turns its neck toward
 * whatever it remembers will track a pilot around its own back, and the view
 * cone stops meaning anything. Flanking only works if facing is *tethered to
 * sight* — no eyes on the pilot, no head turn.
 */

export type EnemyState = 'idle' | 'alert' | 'engage' | 'search';

export interface FacingInput {
  readonly state: EnemyState;
  /** Is the pilot inside the view cone with a clear line of sight, right now? */
  readonly sees: boolean;
  /** The stale position the body would shoot at (the pilot's lagged read). */
  readonly read: readonly [number, number, number];
  /** World point the pilot was last actually seen at, if ever. */
  readonly lastSeen: readonly [number, number, number] | null;
  /** Direction of this frame's step, or null when the body is standing still. */
  readonly walkYaw: number | null;
  readonly spawnYaw: number;
  /** Body position on the floor plane, metres. */
  readonly self: readonly [number, number];
  /**
   * Something just hit this body. A hit is a bearing, not a sighting: the head
   * may snap to it at full rate, because a grunt shot in the back that keeps
   * strolling is a bug the player can feel.
   */
  readonly urgent?: boolean;
}

export interface Facing {
  /** Yaw the body should end up at. */
  readonly yaw: number;
  /**
   * True when the body is orienting on a memory rather than on the pilot.
   * Blind turns run at a fraction of the tracking rate: a grunt that lost you
   * should sweep its head around slowly, not snap 180° in half a second.
   */
  readonly blind: boolean;
}

/** Engine convention: a body faces -Z, so yaw 0 looks down the -Z axis. */
export function yawToward(
  self: readonly [number, number],
  target: readonly [number, number],
): number {
  return Math.atan2(-(target[0] - self[0]), -(target[1] - self[1]));
}

/**
 * Decide the facing for this frame.
 *
 * Returns `null` to mean "keep the current facing". That is the important
 * case: `engage` without eyes on the pilot must NOT turn. The old rule faced
 * `lastSeen` here, and since `lastSeen` trails the pilot by a couple of
 * hundred milliseconds, the body swung around to wherever he had just walked
 * — from the pilot's side, the enemy had eyes in the back of its head.
 */
export function desiredFacing(input: FacingInput): Facing | null {
  const { state, sees, read, lastSeen, walkYaw, spawnYaw, self, urgent } = input;

  // Eyes on the pilot: face the shot.
  if (sees) return { yaw: yawToward(self, [read[0], read[2]]), blind: false };

  // Just got hit: spin toward where the round came from, at full rate. This is
  // the one case where a memory is allowed to turn the head quickly, because
  // the body has a reason to believe it — it is bleeding.
  if (urgent === true && lastSeen !== null) {
    return { yaw: yawToward(self, [lastSeen[0], lastSeen[2]]), blind: false };
  }

  switch (state) {
    case 'idle':
      // Patrolling: face the way it walks. Standing: hold, so a body at rest
      // does not slowly re-aim at the spawn direction for no reason.
      return walkYaw === null ? null : { yaw: walkYaw, blind: false };

    case 'alert':
      // It only ever enters alert from a sighting, so a blind alert is the
      // single frame after losing sight. Hold, and let the state machine take
      // it to `search` next frame.
      return null;

    case 'engage':
      // Committed but blind: it walks to the last known point, so the facing
      // follows the walk (slowly). Standing still means holding still.
      return walkYaw === null ? null : { yaw: walkYaw, blind: true };

    case 'search':
      // Hunting: head for what it remembers, at a slow sweep rate.
      if (lastSeen !== null) {
        return { yaw: yawToward(self, [lastSeen[0], lastSeen[2]]), blind: true };
      }
      return walkYaw === null ? null : { yaw: walkYaw, blind: true };

    default:
      return { yaw: spawnYaw, blind: true };
  }
}
