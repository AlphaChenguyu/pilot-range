/**
 * Look-input guard: turn raw PointerLock movement into something a first-person
 * camera can trust.
 *
 * Two things in the browser routinely hand a game a mouse delta that is far
 * larger than what the player's hand actually did:
 *
 *   1. Re-acquiring pointer lock. While the cursor is free, `pointermove`
 *      still accumulates movement (the engine adds `movementX/Y` on every
 *      mouse event, locked or not). The first frame after the lock lands can
 *      therefore carry the whole sweep of the cursor across the page — the
 *      classic "clicked back into the game and the view spun" bug.
 *   2. Driver / OS glitches. PointerLock deltas occasionally arrive as a
 *      single enormous step (device re-enumeration, DPI switch, a stutter that
 *      batches a frame). One such step at 0.0022 rad/px is a 100°+ spin.
 *
 * The guard is pure and frame-based; it owns no DOM and no clock, so it can be
 * unit tested with plain numbers.
 */

/** How long after a fresh lock the deltas are ignored, in seconds. */
export const LOOK_LOCK_GRACE = 0.12;
/**
 * A single frame asking for more than this many pixels is a glitch, not a
 * flick: at 60 fps that is ~54k px/s, roughly ten times a hard mouse swipe.
 */
export const LOOK_SPIKE_PX = 900;
/** A genuine but very fast swipe is bounded to this many pixels per frame. */
export const LOOK_MAX_STEP_PX = 420;

export interface LookDelta {
  dx: number;
  dy: number;
}

/** Mutable state carried from frame to frame (one per camera). */
export interface LookGuard {
  /** Whether the pointer was locked on the previous frame. */
  locked: boolean;
  /** Seconds of post-lock quiet still to run. */
  grace: number;
  /** Frames whose delta was discarded, for probes and debug readouts. */
  dropped: number;
}

export function createLookGuard(): LookGuard {
  // Start unlocked: the very first locked frame is always a fresh acquisition.
  return { locked: false, grace: LOOK_LOCK_GRACE, dropped: 0 };
}

const clampDt = (dt: number): number => (Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0);

/**
 * Filter one frame of raw pointer-lock movement.
 *
 * Returns the delta the camera may apply. It is `{0,0}` while unlocked, on the
 * frame the lock is gained, for the short grace window after it, and for
 * single-frame spikes. Legitimate fast swipes are clamped instead of dropped.
 */
export function guardLook(guard: LookGuard, raw: LookDelta, locked: boolean, dt: number): LookDelta {
  const none: LookDelta = { dx: 0, dy: 0 };

  if (!locked) {
    // Leaving the lock always re-arms the grace window, so the next
    // acquisition cannot smuggle in the cursor travel that happened while the
    // pointer was free.
    guard.locked = false;
    guard.grace = LOOK_LOCK_GRACE;
    return none;
  }

  const justLocked = !guard.locked;
  guard.locked = true;
  if (justLocked) {
    guard.grace = LOOK_LOCK_GRACE;
    if (raw.dx !== 0 || raw.dy !== 0) guard.dropped += 1;
    return none;
  }

  if (guard.grace > 0) {
    guard.grace = Math.max(0, guard.grace - clampDt(dt));
    if (raw.dx !== 0 || raw.dy !== 0) guard.dropped += 1;
    return none;
  }

  const dx = Number.isFinite(raw.dx) ? raw.dx : 0;
  const dy = Number.isFinite(raw.dy) ? raw.dy : 0;
  const magnitude = Math.hypot(dx, dy);
  if (magnitude <= 0) return none;

  if (magnitude > LOOK_SPIKE_PX) {
    guard.dropped += 1;
    return none;
  }
  if (magnitude > LOOK_MAX_STEP_PX) {
    const scale = LOOK_MAX_STEP_PX / magnitude;
    return { dx: dx * scale, dy: dy * scale };
  }
  return { dx, dy };
}
