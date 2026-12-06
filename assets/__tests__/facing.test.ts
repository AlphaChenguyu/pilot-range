import { describe, expect, it } from 'vitest';
import { angleDelta } from '../gameplay/combat.ts';
import { desiredFacing, yawToward, type FacingInput } from '../gameplay/facing.ts';

/** Yaw is modular: -PI and +PI are the same heading. */
function heading(actual: number, expected: number): void {
  expect(Math.abs(angleDelta(actual, expected))).toBeCloseTo(0);
}

const SELF: readonly [number, number] = [0, 0];
/** Pilot straight down -Z (in front of a body whose yaw is 0). */
const READ_FRONT = [0, 1.6, -5] as const;
/** Pilot straight down +Z (directly behind that body). */
const READ_BACK = [0, 1.6, 5] as const;

function input(over: Partial<FacingInput>): FacingInput {
  return {
    state: 'engage',
    sees: true,
    read: READ_FRONT,
    lastSeen: READ_FRONT,
    walkYaw: null,
    spawnYaw: 0,
    self: SELF,
    ...over,
  };
}

describe('yawToward', () => {
  it('points yaw 0 down -Z', () => {
    expect(yawToward(SELF, [0, -3])).toBeCloseTo(0);
  });

  it('mirrors around the -Z axis', () => {
    expect(yawToward(SELF, [3, 0])).toBeCloseTo(-Math.PI / 2);
    expect(yawToward(SELF, [-3, 0])).toBeCloseTo(Math.PI / 2);
  });
});

describe('desiredFacing', () => {
  it('faces the shot when the pilot is in sight', () => {
    const f = desiredFacing(input({ sees: true, read: READ_BACK }));
    expect(f).not.toBeNull();
    expect(f!.blind).toBe(false);
    heading(f!.yaw, Math.PI);
  });

  it('refuses to turn at all when engaging but blind', () => {
    // The flanking bug in one assertion: eyes off the pilot, feet planted, and
    // the body must keep its current heading instead of whipping around.
    const f = desiredFacing(input({ sees: false, state: 'engage', walkYaw: null }));
    expect(f).toBeNull();
  });

  it('turns only along its own walk when engaging blind', () => {
    const f = desiredFacing(input({ sees: false, state: 'engage', walkYaw: 1.0 }));
    expect(f).toEqual({ yaw: 1.0, blind: true });
  });

  it('marks every turn that follows a memory as blind', () => {
    for (const state of ['alert', 'engage', 'search'] as const) {
      const f = desiredFacing(input({ sees: false, state, lastSeen: READ_BACK, walkYaw: 0.7 }));
      if (f !== null) expect(f.blind, `${state} turned at full speed while blind`).toBe(true);
    }
  });

  it('holds a standing alert instead of scanning', () => {
    expect(desiredFacing(input({ sees: false, state: 'alert' }))).toBeNull();
  });

  it('sweeps toward the remembered point while searching', () => {
    const f = desiredFacing(input({ sees: false, state: 'search', lastSeen: READ_BACK }));
    expect(f).not.toBeNull();
    heading(f!.yaw, Math.PI);
    expect(f!.blind).toBe(true);
  });

  it('falls back to the walk direction when searching with no memory', () => {
    const f = desiredFacing(input({ sees: false, state: 'search', lastSeen: null, walkYaw: -0.4 }));
    expect(f).toEqual({ yaw: -0.4, blind: true });
  });

  it('holds a standing idle body and faces a walking one', () => {
    expect(desiredFacing(input({ state: 'idle', sees: false, walkYaw: null }))).toBeNull();
    expect(desiredFacing(input({ state: 'idle', sees: false, walkYaw: 0.25 }))).toEqual({
      yaw: 0.25,
      blind: false,
    });
  });

  it('snaps to the impact bearing when it has just been hit', () => {
    // Shot in the back: no eyes on the pilot, feet planted, and yet the head
    // must come around — at full rate, not the blind sweep.
    const f = desiredFacing(
      input({ state: 'idle', sees: false, walkYaw: null, lastSeen: READ_BACK, urgent: true }),
    );
    expect(f).not.toBeNull();
    heading(f!.yaw, Math.PI);
    expect(f!.blind).toBe(false);
  });

  it('keeps the sight-driven facing when urgency has nothing to aim at', () => {
    // Urgent with no remembered bearing must not invent one.
    const f = desiredFacing(
      input({ state: 'engage', sees: false, walkYaw: null, lastSeen: null, urgent: true }),
    );
    expect(f).toBeNull();
  });
});
