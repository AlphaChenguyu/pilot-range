import { describe, expect, it } from 'vitest';
import {
  LOOK_LOCK_GRACE,
  LOOK_MAX_STEP_PX,
  LOOK_SPIKE_PX,
  createLookGuard,
  guardLook,
  type LookGuard,
} from '../gameplay/look.ts';

const DT = 1 / 60;
const NONE = { dx: 0, dy: 0 };

/** Advance the guard through the post-lock quiet window. */
function settle(guard: LookGuard): void {
  for (let i = 0; i < 30 && guard.grace > 0; i += 1) guardLook(guard, NONE, true, DT);
}

describe('look guard', () => {
  it('applies nothing while the pointer is free', () => {
    const guard = createLookGuard();
    expect(guardLook(guard, { dx: 120, dy: -40 }, false, DT)).toEqual(NONE);
    expect(guardLook(guard, { dx: 3, dy: 3 }, false, DT)).toEqual(NONE);
  });

  it('drops the frame the lock is gained, and the ones right after it', () => {
    const guard = createLookGuard();
    // The cursor swept across the page before the click that took control: the
    // engine reports all of it on the first locked frame.
    expect(guardLook(guard, { dx: 640, dy: 20 }, true, DT)).toEqual(NONE);
    expect(guardLook(guard, { dx: 40, dy: 0 }, true, DT)).toEqual(NONE);
    expect(guard.dropped).toBe(2);
  });

  it('passes ordinary deltas through once the grace window is over', () => {
    const guard = createLookGuard();
    guardLook(guard, NONE, true, DT);
    settle(guard);
    expect(guard.grace).toBe(0);
    expect(guardLook(guard, { dx: 7, dy: -4 }, true, DT)).toEqual({ dx: 7, dy: -4 });
    expect(guardLook(guard, { dx: -1.5, dy: 2.25 }, true, DT)).toEqual({ dx: -1.5, dy: 2.25 });
  });

  it('re-arms the quiet window on every unlock', () => {
    const guard = createLookGuard();
    guardLook(guard, NONE, true, DT);
    settle(guard);
    expect(guardLook(guard, { dx: 5, dy: 0 }, true, DT)).not.toEqual(NONE);

    // Esc, mouse across the screen, click back in.
    expect(guardLook(guard, { dx: 900, dy: 0 }, false, DT)).toEqual(NONE);
    expect(guard.grace).toBeCloseTo(LOOK_LOCK_GRACE, 6);
    expect(guardLook(guard, { dx: 900, dy: 0 }, true, DT)).toEqual(NONE);
  });

  it('discards a driver spike instead of spinning the camera', () => {
    const guard = createLookGuard();
    guardLook(guard, NONE, true, DT);
    settle(guard);
    // 0.0022 rad/px x 2500 px = 5.5 rad = 315 degrees of instantaneous spin.
    expect(guardLook(guard, { dx: LOOK_SPIKE_PX + 1, dy: 0 }, true, DT)).toEqual(NONE);
    expect(guardLook(guard, { dx: 0, dy: -(LOOK_SPIKE_PX + 400) }, true, DT)).toEqual(NONE);
    expect(guard.dropped).toBe(2);
    // The next honest frame still comes through.
    expect(guardLook(guard, { dx: 6, dy: 0 }, true, DT)).toEqual({ dx: 6, dy: 0 });
  });

  it('clamps a genuinely fast swipe rather than dropping it', () => {
    const guard = createLookGuard();
    guardLook(guard, NONE, true, DT);
    settle(guard);
    const fast = guardLook(guard, { dx: LOOK_MAX_STEP_PX * 2, dy: 0 }, true, DT);
    expect(Math.hypot(fast.dx, fast.dy)).toBeCloseTo(LOOK_MAX_STEP_PX, 6);
    expect(fast.dx).toBeCloseTo(LOOK_MAX_STEP_PX, 6);
    // Direction is preserved when both axes are involved.
    const diagonal = guardLook(guard, { dx: 400, dy: 400 }, true, DT);
    expect(diagonal.dx).toBeCloseTo(diagonal.dy, 6);
    expect(Math.hypot(diagonal.dx, diagonal.dy)).toBeCloseTo(LOOK_MAX_STEP_PX, 6);
  });

  it('treats missing or broken values as no movement', () => {
    const guard = createLookGuard();
    guardLook(guard, NONE, true, DT);
    settle(guard);
    expect(guardLook(guard, { dx: Number.NaN, dy: 0 }, true, DT)).toEqual(NONE);
    expect(guardLook(guard, { dx: 0, dy: Number.POSITIVE_INFINITY }, true, DT)).toEqual(NONE);
    expect(guard.dropped).toBe(0);
  });
});
