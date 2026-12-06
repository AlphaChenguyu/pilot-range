import { describe, expect, it } from 'vitest';
import {
  IDLE_STATE,
  MOVE,
  horizontalSpeed,
  stepMovement,
  type MoveContext,
  type MoveIntent,
  type MoveState,
} from '../gameplay/movement.ts';
import { CURVED_WALLS, LEVEL_BOXES, PLAYER_SPAWN, probeWall, raycastLevel } from '../gameplay/level.ts';

const DT = 1 / 60;
const GROUNDED: MoveContext = { grounded: true, wall: null };
const AIRBORNE: MoveContext = { grounded: false, wall: null };

const intent = (patch: Partial<MoveIntent> = {}): MoveIntent => ({
  wishX: 0,
  wishZ: 0,
  sprint: false,
  jump: false,
  crouchPressed: false,
  crouchHeld: false,
  ...patch,
});

function run(state: MoveState, steps: number, input: MoveIntent, context: MoveContext): MoveState {
  let current = state;
  for (let i = 0; i < steps; i += 1) current = stepMovement(current, input, context, DT);
  return current;
}

describe('pilot slide', () => {
  it('boosts above sprint speed on entry and decays while held', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    expect(horizontalSpeed(state)).toBeGreaterThan(MOVE.sprintSpeed - 0.3);

    state = stepMovement(state, intent({ wishZ: -1, sprint: true, crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    expect(state.sliding).toBe(true);
    expect(horizontalSpeed(state)).toBeGreaterThan(MOVE.slideBoost - 0.6);

    const afterDecay = run(state, 40, intent({ crouchHeld: true }), GROUNDED);
    expect(horizontalSpeed(afterDecay)).toBeLessThan(horizontalSpeed(state));
    expect(horizontalSpeed(afterDecay)).toBeGreaterThanOrEqual(MOVE.slideMinSpeed - 0.01);
  });

  it('ends after the slide duration and after releasing crouch', () => {
    let state = stepMovement(IDLE_STATE, intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    expect(state.sliding).toBe(false); // Too slow to start a slide from standstill.

    state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    const held = run(state, Math.ceil(MOVE.slideDuration / DT) + 2, intent({ crouchHeld: true }), GROUNDED);
    expect(held.sliding).toBe(false);
  });

  it('stays sliding under a low ceiling even past duration and crouch release', () => {
    const LOW: MoveContext = { grounded: true, wall: null, canStand: false };
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    const underGate = run(state, Math.ceil(MOVE.slideDuration / DT) + 20, intent(), LOW);
    expect(underGate.sliding).toBe(true);
    expect(horizontalSpeed(underGate)).toBeGreaterThanOrEqual(MOVE.slideMinSpeed - 0.01);
  });

  it('ends a forced slide at the hard cap even without headroom', () => {
    const LOW: MoveContext = { grounded: true, wall: null, canStand: false };
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    const overCap = run(state, Math.ceil(MOVE.slideForcedCap / DT) + 5, intent({ crouchHeld: true }), LOW);
    expect(overCap.sliding).toBe(false);
  });

  it('drifts, not launches: air wish input builds speed slowly', () => {
    // Vertical jump from standstill, then hold a direction key mid-air.
    const air = stepMovement(IDLE_STATE, intent({ jump: true }), GROUNDED, DT);
    const drifting = run({ ...air, vx: 0, vz: 0 }, Math.ceil(0.3 / DT), intent({ wishX: 1 }), AIRBORNE);
    const lateral = Math.abs(drifting.vx);
    // 0.3 s of air steering must stay a nudge, not a launch.
    expect(lateral).toBeGreaterThan(0.5);
    expect(lateral).toBeLessThan(3);
  });

  it('blocks jumping out of a slide when there is no headroom', () => {
    const LOW: MoveContext = { grounded: true, wall: null, canStand: false };
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    const blocked = stepMovement(state, intent({ jump: true }), LOW, DT);
    expect(blocked.sliding).toBe(true);
    expect(blocked.vy).toBeLessThanOrEqual(0);

    const free = stepMovement(state, intent({ jump: true }), GROUNDED, DT);
    expect(free.vy).toBeGreaterThan(0);
    expect(free.sliding).toBe(false);
  });
});

describe('pilot jumps', () => {
  it('allows exactly one ground jump plus one mid-air jump', () => {
    let state = stepMovement(IDLE_STATE, intent({ jump: true }), GROUNDED, DT);
    expect(state.jumps).toBe(1);
    expect(state.vy).toBeGreaterThan(0);

    let airborne = run(state, 10, intent(), AIRBORNE);
    expect(airborne.jumps).toBe(1);

    airborne = stepMovement(airborne, intent({ jump: true }), AIRBORNE, DT);
    expect(airborne.jumps).toBe(2);

    const third = stepMovement(airborne, intent({ jump: true }), AIRBORNE, DT);
    expect(third.jumps).toBe(2);
    expect(third.vy).toBeLessThan(airborne.vy);
  });

  it('resets the jump budget on landing', () => {
    const airborne = { ...IDLE_STATE, jumps: 2, vy: -6 };
    const landed = stepMovement(airborne, intent(), GROUNDED, DT);
    expect(landed.jumps).toBe(0);
  });

  it('floats: a jump hangs longer in the air than a 24 m/s^2 fall', () => {
    // Integrate one flat jump until the velocity turns over.
    let state = stepMovement(IDLE_STATE, intent({ jump: true }), GROUNDED, DT);
    const startVy = state.vy;
    let apex = 0;
    let riseTime = 0;
    for (let i = 0; i < 240 && state.vy > 0; i += 1) {
      state = stepMovement(state, intent(), AIRBORNE, DT);
      apex += state.vy * DT;
      riseTime += DT;
    }
    // Hang time is symmetric on flat ground, so airtime ~ 2 * riseTime.
    expect(apex).toBeGreaterThan(1.3);
    expect(apex).toBeLessThan(1.7);
    expect(riseTime).toBeGreaterThan(0.38);
    // Sanity: the old 24 m/s^2 / 8.1 m/s jump only hung ~0.34 s on the way up.
    expect(startVy / MOVE.gravity).toBeCloseTo(riseTime, 1);
  });
});

describe('pilot wall run', () => {
  const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };

  it('attaches while airborne with enough speed and climbs shallowly', () => {
    const moving = { ...IDLE_STATE, vx: 0, vz: -7, vy: -5 };
    const attached = run(moving, 6, intent(), WALL);
    expect(attached.wallRun).toBe(true);
    expect(attached.vy).toBeGreaterThan(-5);
  });

  it('rejects walls below the minimum speed', () => {
    const slow = { ...IDLE_STATE, vx: 0, vz: -2, vy: -2 };
    const attached = run(slow, 6, intent(), WALL);
    expect(attached.wallRun).toBe(false);
  });

  it('drops off after the stick duration and kicks off the wall on jump', () => {
    const moving = { ...IDLE_STATE, vx: 0, vz: -9, vy: -3 };
    const long = run(moving, Math.ceil(MOVE.wallStickDuration / DT) + 5, intent(), WALL);
    expect(long.wallRun).toBe(false);

    const attached = run(moving, 6, intent(), WALL);
    const jumped = stepMovement(attached, intent({ jump: true }), WALL, DT);
    expect(jumped.wallRun).toBe(false);
    expect(jumped.vx).toBeGreaterThan(4); // pushed out along +X wall normal
    expect(jumped.vy).toBeGreaterThan(6);
  });
});

describe('wall run direction (no backwards wall slide)', () => {
  const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };
  /** Attached and running along -Z with the camera looking that way. */
  const runningNorth = (): MoveState =>
    run(
      { ...IDLE_STATE, vz: -9, vy: -3 },
      6,
      intent({ wishZ: -1 }),
      { ...WALL, facing: { x: 0, z: -1 } },
    );

  it('stays on the wall while the input keeps pointing along the run', () => {
    const held = run(runningNorth(), 20, intent({ wishZ: -1 }), { ...WALL, facing: { x: 0, z: -1 } });
    expect(held.wallRun).toBe(true);
    expect(held.vz).toBeLessThan(-6);
  });

  it('drops off when the input reverses instead of sliding backwards', () => {
    const before = runningNorth();
    expect(before.wallRun).toBe(true);
    const reversed = stepMovement(before, intent({ wishZ: 1 }), { ...WALL, facing: { x: 0, z: 1 } }, DT);
    expect(reversed.wallRun).toBe(false);
    expect(reversed.wallCooldown).toBeGreaterThan(0);
    // A reverse drop is a peel-off, not a wall kick: no exit boost.
    expect(horizontalSpeed(reversed)).toBeLessThanOrEqual(horizontalSpeed(before) + 1e-6);
  });

  it('drops off when the camera turns around and W is still held', () => {
    // Turning the view 180 degrees re-aims W against the run: same rule as S.
    const before = runningNorth();
    const turned = stepMovement(before, intent({ wishZ: 1 }), { ...WALL, facing: { x: 0, z: 1 } }, DT);
    expect(turned.wallRun).toBe(false);
  });

  it('keeps running when the input is sideways', () => {
    const before = runningNorth();
    const sideways = stepMovement(before, intent({ wishX: 1 }), { ...WALL, facing: { x: 0, z: -1 } }, DT);
    expect(sideways.wallRun).toBe(true);
  });

  it('never attaches while backpedalling along the wall', () => {
    // Travelling -Z at 7 m/s but looking +Z: that is a backwards wall slide.
    const backpedal = stepMovement(
      { ...IDLE_STATE, vz: -7, vy: -2 },
      intent({ wishZ: 1 }),
      { ...WALL, facing: { x: 0, z: 1 } },
      DT,
    );
    expect(backpedal.wallRun).toBe(false);
    expect(backpedal.lastWallAttach).toBe(0);
  });

  it('attaches when the pilot looks the way the run will go', () => {
    const forward = stepMovement(
      { ...IDLE_STATE, vz: -7, vy: -2 },
      intent({ wishZ: -1 }),
      { ...WALL, facing: { x: 0, z: -1 } },
      DT,
    );
    expect(forward.wallRun).toBe(true);
    expect(forward.vz).toBeLessThan(-7);
  });

  it('never attaches while the input fights the run direction', () => {
    // No facing check here: the input alone is enough to reject the attach,
    // which is what stops a held S from attaching and peeling off forever.
    const off = stepMovement({ ...IDLE_STATE, vz: -7, vy: -2 }, intent({ wishZ: 1 }), WALL, DT);
    expect(off.wallRun).toBe(false);
  });

  it('never attaches when the input pulls off the wall', () => {
    const away = stepMovement(
      { ...IDLE_STATE, vz: -7, vy: -2 },
      intent({ wishX: 1 }),
      { ...WALL, facing: { x: 0, z: -1 } },
      DT,
    );
    expect(away.wallRun).toBe(false);
  });

  it('never attaches head-on while looking away from the wall', () => {
    // Moving -X into the wall (normal +X) with the camera facing +X: the pilot
    // is backing into a wall they are not looking at.
    const backIn = stepMovement(
      { ...IDLE_STATE, vx: -6, vy: -2 },
      intent({ wishX: -1 }),
      { ...WALL, facing: { x: 1, z: 0 } },
      DT,
    );
    expect(backIn.wallRun).toBe(false);

    // The same arrival while looking into the wall is the normal face press.
    const faceIn = stepMovement(
      { ...IDLE_STATE, vx: -6, vy: -2 },
      intent({ wishX: -1 }),
      { ...WALL, facing: { x: -1, z: 0 } },
      DT,
    );
    expect(faceIn.wallRun).toBe(true);
  });
});

describe('wall run camera commitment (turning around peels off)', () => {
  const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };
  const LOOKING_NORTH = { ...WALL, facing: { x: 0, z: -1 } };
  const LOOKING_SOUTH = { ...WALL, facing: { x: 0, z: 1 } };
  const runningNorth = (): MoveState =>
    // 0.5 s of run first: the camera rule is armed only after the attach
    // swing (MOVE.wallLookGrace), so the view test has to start past it.
    run({ ...IDLE_STATE, vz: -9, vy: -3 }, 30, intent({ wishZ: -1 }), LOOKING_NORTH);

  it('does not count the attach swing as looking away', () => {
    // A head-on press onto a curve starts the run at right angles to the view;
    // that must not peel the pilot off before they can swing the camera over.
    const justAttached = run({ ...IDLE_STATE, vz: -9, vy: -3 }, 6, intent({ wishZ: -1 }), LOOKING_NORTH);
    expect(justAttached.wallRun).toBe(true);
    expect(justAttached.wallTime).toBeLessThan(MOVE.wallLookGrace);
    const swinging = run(justAttached, 15, intent(), LOOKING_SOUTH);
    expect(swinging.wallRun).toBe(true);
    // Once the swing is over the same view ends the run.
    const settled = run(swinging, 30, intent(), LOOKING_SOUTH);
    expect(settled.wallRun).toBe(false);
  });

  it('peels off when the view turns around with no key held', () => {
    const before = runningNorth();
    expect(before.wallRun).toBe(true);
    // A single frame of dwell must not end the run...
    const firstFrame = stepMovement(before, intent(), LOOKING_SOUTH, DT);
    expect(firstFrame.wallRun).toBe(true);
    // ...but a view that stays turned does.
    const dropped = run(before, 10, intent(), LOOKING_SOUTH);
    expect(dropped.wallRun).toBe(false);
    expect(dropped.wallCooldown).toBeGreaterThan(0);
    // Peel-off, not a kick: the run never pays the exit boost.
    expect(horizontalSpeed(dropped)).toBeLessThanOrEqual(horizontalSpeed(before) + 1e-6);
  });

  it('peels off when the view turns around and S keeps pointing along the run', () => {
    // After a 180 turn, S points the way the pilot is travelling again, so the
    // input rule reads it as "still committing". Only the camera can tell.
    const dropped = run(runningNorth(), 10, intent({ wishZ: 1 }), LOOKING_SOUTH);
    expect(dropped.wallRun).toBe(false);
  });

  it('keeps the run while the view only looks sideways', () => {
    const side = { ...WALL, facing: { x: 1, z: 0 } };
    const held = run(runningNorth(), 30, intent(), side);
    expect(held.wallRun).toBe(true);
  });

  it('forgives a quick flick back to the run direction', () => {
    const flicked = run(runningNorth(), 5, intent(), LOOKING_SOUTH); // 0.083 s < dwell
    expect(flicked.wallRun).toBe(true);
    expect(flicked.wallLookTime).toBeGreaterThan(0);
    // Coming back resets the dwell instead of banking it toward a later drop.
    const back = stepMovement(flicked, intent(), LOOKING_NORTH, DT);
    expect(back.wallRun).toBe(true);
    expect(back.wallLookTime).toBe(0);
  });

  it('peels off on a curved wall without locking it', () => {
    const CURVE: MoveContext = {
      grounded: false,
      wall: { nx: 1, nz: 0, id: 'curve-north', curved: true },
    };
    const before = run({ ...IDLE_STATE, vz: -9, vy: -3 }, 30, intent({ wishZ: -1 }), {
      ...CURVE,
      facing: { x: 0, z: -1 },
    });
    expect(before.wallRun).toBe(true);
    const dropped = run(before, 10, intent(), { ...CURVE, facing: { x: 0, z: 1 } });
    expect(dropped.wallRun).toBe(false);
    // Curved walls are exempt from the same-wall lock.
    expect(dropped.wallLockId).toBe('');
  });
});

describe('pilot slide hop', () => {
  it('jumps out of a slide without losing the slide speed', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    const slideSpeed = horizontalSpeed(state);
    expect(state.sliding).toBe(true);

    const hopped = stepMovement(state, intent({ wishZ: -1, jump: true }), GROUNDED, DT);
    expect(hopped.sliding).toBe(false);
    expect(hopped.jumps).toBe(1);
    expect(hopped.vy).toBeGreaterThan(6);
    // A slide this fast is already past the hop-boost limit, so the speed is
    // preserved rather than multiplied — hopping must never compound momentum.
    expect(horizontalSpeed(hopped)).toBeGreaterThanOrEqual(slideSpeed - 0.01);
    expect(horizontalSpeed(hopped)).toBeLessThanOrEqual(MOVE.maxSpeed + 1e-6);
  });

  it('allows a new slide immediately after landing again', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(state, intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    state = stepMovement(state, intent({ wishZ: -1, jump: true }), GROUNDED, DT);
    const landed = run(state, 24, intent({ wishZ: -1 }), GROUNDED);
    const again = stepMovement(landed, intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }), GROUNDED, DT);
    expect(again.sliding).toBe(true);
  });

  it('gains speed on slide entry instead of only matching sprint speed', () => {
    const sprinting = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    const slide = stepMovement(
      sprinting,
      intent({ wishZ: -1, sprint: true, crouchPressed: true, crouchHeld: true }),
      GROUNDED,
      DT,
    );
    expect(horizontalSpeed(slide)).toBeGreaterThan(horizontalSpeed(sprinting) * 1.05);
  });

  it('holds almost all of its speed through the whole slide', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(
      state,
      intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }),
      GROUNDED,
      DT,
    );
    const entry = horizontalSpeed(state);
    const mid = run(state, Math.ceil(0.6 / DT), intent({ crouchHeld: true }), GROUNDED);
    // Half a second in, a slide should still be quick enough to commit to.
    expect(horizontalSpeed(mid)).toBeGreaterThan(entry * 0.85);
    expect(horizontalSpeed(mid)).toBeGreaterThan(MOVE.sprintSpeed);
  });

  it('cancels into a jump that still has its double jump', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    state = stepMovement(
      state,
      intent({ wishZ: -1, crouchPressed: true, crouchHeld: true }),
      GROUNDED,
      DT,
    );
    const hopped = stepMovement(state, intent({ wishZ: -1, jump: true, crouchHeld: true }), GROUNDED, DT);
    expect(hopped.sliding).toBe(false);
    expect(hopped.vy).toBeGreaterThan(0);
    expect(hopped.jumps).toBe(1);

    // Mid-air the second jump must still be available.
    const air = run(hopped, 6, intent(), AIRBORNE);
    const doubled = stepMovement(air, intent({ jump: true }), AIRBORNE, DT);
    expect(doubled.jumps).toBe(2);
    expect(doubled.vy).toBeGreaterThan(air.vy);
  });

  it('never turns into a backward slide when holding S', () => {
    let state = run(IDLE_STATE, 60, intent({ wishZ: -1, sprint: true }), GROUNDED);
    // Enter the slide holding back-input: direction must follow the velocity.
    state = stepMovement(
      state,
      intent({ wishZ: 1, crouchPressed: true, crouchHeld: true }),
      GROUNDED,
      DT,
    );
    expect(state.sliding).toBe(true);
    expect(state.vz).toBeLessThan(0); // still travelling -Z (forward at yaw 0)

    // Keep holding S for the whole slide: direction may not flip.
    const held = run(state, 60, intent({ wishZ: 1, crouchHeld: true }), GROUNDED);
    expect(held.vz).toBeLessThan(0);
    expect(Math.abs(held.vz)).toBeGreaterThan(Math.abs(held.vx));
  });
});

describe('momentum ceiling', () => {
  it('never exceeds maxSpeed however often a wall is kicked', () => {
    const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };
    let state = { ...IDLE_STATE, vx: 0, vz: -11, vy: -1 };
    let peak = 0;
    for (let i = 0; i < 40; i += 1) {
      // Attach, then immediately kick off the wall again.
      state = run(state, 1, intent(), WALL);
      state = stepMovement(state, intent({ jump: true, wishZ: -1 }), WALL, DT);
      state = { ...state, wallCooldown: 0 };
      peak = Math.max(peak, horizontalSpeed(state));
      // A couple of airborne frames before the next wall.
      state = run(state, 3, intent({ wishZ: -1 }), AIRBORNE);
      peak = Math.max(peak, horizontalSpeed(state));
    }
    expect(peak).toBeLessThanOrEqual(MOVE.maxSpeed + 1e-6);
  });

  it('stops the entry boost from compounding on repeated attaches', () => {
    const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };
    const fast = { ...IDLE_STATE, vx: 0, vz: -12, vy: -1 };
    const attached = run(fast, 1, intent(), WALL);
    // Already above the goal speed: attach must not inflate it further.
    expect(horizontalSpeed(attached)).toBeLessThanOrEqual(12 + 1e-6);
  });
});

describe('ground feel', () => {
  it('stops within a couple of metres after the key is released', () => {
    let state: MoveState = { ...IDLE_STATE, vx: 0, vz: -MOVE.sprintSpeed };
    let distance = 0;
    for (let i = 0; i < 60; i += 1) {
      state = stepMovement(state, intent(), GROUNDED, DT);
      distance += horizontalSpeed(state) * DT;
    }
    expect(horizontalSpeed(state)).toBe(0);
    // Was 3.4 m at friction 11, which read as skating.
    expect(distance).toBeLessThan(2.6);
    expect(distance).toBeGreaterThan(1.2);
  });

  it('reverses a strafe flip instead of arcing through it', () => {
    const state: MoveState = { ...IDLE_STATE, vx: MOVE.sprintSpeed, vz: 0 };
    // Braking applies only while the input fights the momentum, so a full
    // reverse from +sprint to -sprint lands in ~11 frames (0.18 s; was 0.28).
    const flipped = run(state, 12, intent({ wishX: -1, sprint: true }), GROUNDED);
    expect(flipped.vx).toBeLessThan(0);
    expect(horizontalSpeed(flipped)).toBeGreaterThan(MOVE.sprintSpeed * 0.95);
  });
});

describe('air momentum', () => {
  it('does not drag carried speed back down to the sprint cap', () => {
    // Leaving a wall run at 11 m/s: steering must preserve it, not snap to 8.6.
    const fast = { ...IDLE_STATE, vx: 0, vz: -11 };
    const held = run(fast, 40, intent({ wishZ: -1 }), AIRBORNE);
    expect(horizontalSpeed(held)).toBeGreaterThan(10.8);
  });

  it('still accelerates up to the air cap when slower than it', () => {
    const slow = { ...IDLE_STATE, vx: 0, vz: -4 };
    const built = run(slow, 30, intent({ wishZ: -1 }), AIRBORNE);
    expect(horizontalSpeed(built)).toBeGreaterThan(4);
  });
});

/**
 * Air strafe: the along-wish budget is small on purpose. Held fixed it is worth
 * a few degrees of drift; kept perpendicular by a continuous mouse turn it pays
 * a little speed every frame. That asymmetry is the skill the tutorial teaches
 * ("空中转向"), and it is what makes a wall kick convertible into forward speed.
 */
describe('air strafe', () => {
  /** One second of holding the input perpendicular to the current velocity. */
  function strafeCircle(startSpeed: number, steps: number): MoveState {
    let state: MoveState = { ...IDLE_STATE, vx: 0, vz: -startSpeed };
    for (let i = 0; i < steps; i += 1) {
      const speed = horizontalSpeed(state);
      // Perpendicular to travel: what a mouse turn keeps supplying.
      const wx = -state.vz / speed;
      const wz = state.vx / speed;
      state = stepMovement(state, intent({ wishX: wx, wishZ: wz }), AIRBORNE, DT);
    }
    return state;
  }

  it('adds speed while the input stays off-axis', () => {
    const turned = strafeCircle(10, 60);
    const gained = horizontalSpeed(turned) - 10;
    // A real gain, but a gradual one: a second of hard strafing is worth a few
    // tenths of a metre per second, not a new top speed.
    expect(gained).toBeGreaterThan(0.2);
    expect(gained).toBeLessThan(1.5);
    // ...and it is a turn as well: the heading has swung away from -Z.
    expect(Math.abs(turned.vx)).toBeGreaterThan(4);
  });

  it('pays nothing when the input already lines up with travel', () => {
    // Holding W in a straight line is not a speed source: the budget is spent
    // the instant the velocity points at the input.
    const held = run({ ...IDLE_STATE, vx: 0, vz: -10 }, 40, intent({ wishZ: -1 }), AIRBORNE);
    expect(horizontalSpeed(held)).toBeLessThan(10.05);
  });

  it('never pushes past the global speed ceiling', () => {
    const capped = strafeCircle(MOVE.maxSpeed, 180);
    expect(horizontalSpeed(capped)).toBeLessThanOrEqual(MOVE.maxSpeed + 1e-6);
  });
});

/**
 * Landing momentum: the difference between "the chain continues" and "the game
 * stops you at the door". Above sprint speed the landed velocity now bleeds at
 * MOVE.landFriction for MOVE.landMomentumWindow instead of being pulled to
 * sprint speed at 62 m/s^2 (which eats any carried surplus in two frames).
 */
describe('landing momentum', () => {
  const TOUCHDOWN: MoveContext = { grounded: true, wasGrounded: false, wall: null };

  it('keeps the speed the pilot landed with', () => {
    // A kick's arrival speed, inside the ceiling: the landing window has to
    // hold it rather than grind it back to sprint.
    const fast: MoveState = { ...IDLE_STATE, vx: 0, vz: -10.6, vy: -2 };
    const touch = stepMovement(fast, intent({ wishZ: -1, sprint: true }), TOUCHDOWN, DT);
    expect(touch.landTimer).toBeGreaterThan(0);
    expect(horizontalSpeed(touch)).toBeGreaterThan(10.4);

    const stillMoving = run(
      touch,
      Math.ceil(MOVE.landMomentumWindow / DT) - 3,
      intent({ wishZ: -1, sprint: true }),
      GROUNDED,
    );
    expect(horizontalSpeed(stillMoving)).toBeGreaterThan(10.1);
  });

  it('hands back to normal ground friction once the window closes', () => {
    const fast: MoveState = { ...IDLE_STATE, vx: 0, vz: -12, vy: -2 };
    const touch = stepMovement(fast, intent({ wishZ: -1, sprint: true }), TOUCHDOWN, DT);
    const settled = run(touch, 40, intent({ wishZ: -1, sprint: true }), GROUNDED);
    expect(settled.landTimer).toBe(0);
    expect(horizontalSpeed(settled)).toBeCloseTo(MOVE.sprintSpeed, 1);
  });

  it('only opens the window above sprint speed', () => {
    const slow: MoveState = { ...IDLE_STATE, vx: 0, vz: -6, vy: -2 };
    const touch = stepMovement(slow, intent({ wishZ: -1 }), TOUCHDOWN, DT);
    expect(touch.landTimer).toBe(0);
  });

  it('still brakes when the input fights the momentum', () => {
    // A landing must not become a free 180 at full speed.
    const fast: MoveState = { ...IDLE_STATE, vx: 0, vz: -12, vy: -2 };
    const touch = stepMovement(fast, intent({ wishZ: 1, sprint: true }), TOUCHDOWN, DT);
    const reversed = run(touch, 20, intent({ wishZ: 1, sprint: true }), GROUNDED);
    expect(reversed.vz).toBeGreaterThan(0);
    expect(horizontalSpeed(reversed)).toBeLessThan(MOVE.sprintSpeed + 0.2);
  });
});

describe('pilot wall mechanics', () => {
  const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };

  it('boosts speed on attach, then converges on the wall goal speed', () => {
    const approaching = { ...IDLE_STATE, vx: 0, vz: -6, vy: -2 };
    const attached = run(approaching, 1, intent(), WALL);
    expect(attached.wallRun).toBe(true);
    expect(attached.lastWallAttach).toBe(1);
    const entrySpeed = horizontalSpeed(attached);
    expect(entrySpeed).toBeGreaterThan(6 * MOVE.wallEntryBoost - 0.5);
    // The attach nudge is bounded by the goal: a run can never be handed more
    // than wallEntryBoost of the goal speed in the attach frame.
    expect(entrySpeed).toBeLessThanOrEqual(MOVE.wallRunSpeed * MOVE.wallEntryBoost + 1e-6);

    // The entry is below the goal here, so the wall accelerates instead.
    const later = run(attached, 15, intent(), WALL);
    expect(later.wallRun).toBe(true);
    expect(horizontalSpeed(later)).toBeGreaterThan(entrySpeed);
    expect(horizontalSpeed(later)).toBeLessThanOrEqual(MOVE.wallRunSpeed + 1e-6);
  });

  it('never loses speed when attaching, even on a diagonal approach', () => {
    // 3 m/s into the wall + 7 m/s along it = 7.6 m/s arrival.
    const diagonal = { ...IDLE_STATE, vx: 3, vz: -7, vy: -2 };
    const arrival = Math.hypot(3, 7);
    const attached = run(diagonal, 1, intent(), WALL);
    expect(attached.wallRun).toBe(true);
    expect(horizontalSpeed(attached)).toBeGreaterThanOrEqual(arrival);
  });

  it('locks height at attach: vy zeroed, gravity suspended for the hold window', () => {
    const rising = { ...IDLE_STATE, vx: 0, vz: -7, vy: 7 };
    const attached = run(rising, 1, intent(), WALL);
    expect(attached.wallRun).toBe(true);
    // TTF2 height lock: attach zeroes vy and the run is horizontal until
    // wallHoldTime elapses.
    expect(attached.vy).toBe(0);
  });

  it('keeps full speed chaining onto a perpendicular wall', () => {
    // Moving straight at wall 2 (+X) after a kick off wall 1: the old
    // into-component deletion zeroed the transfer; the chain rule must
    // rotate the velocity onto the new wall's tangent at full magnitude.
    const incoming = { ...IDLE_STATE, vx: 6, vz: 0, vy: 0 };
    const chained = stepMovement(incoming, intent(), { grounded: false, wall: { nx: 1, nz: 0 } }, DT);
    expect(chained.wallRun).toBe(true);
    // Entry boost applies on top of the preserved magnitude.
    expect(Math.hypot(chained.vx, chained.vz)).toBeCloseTo(6 * MOVE.wallEntryBoost, 4);
    // Velocity now runs along the new wall's tangent (±Z), not into it.
    expect(chained.vx).toBeCloseTo(0, 4);
    expect(Math.abs(chained.vz)).toBeCloseTo(6 * MOVE.wallEntryBoost, 4);
  });

  it('kicks off a wall it merely touches, without a wall run', () => {
    const touching = { ...IDLE_STATE, vx: 0, vz: -5, vy: -3, wallCooldown: 0 };
    const kicked = stepMovement(touching, intent({ jump: true }), WALL, DT);
    expect(kicked.wallRun).toBe(false);
    expect(kicked.lastWallKick).toBe(1);
    expect(kicked.vx).toBeCloseTo(MOVE.contactKickOut, 4);
    expect(Math.abs(kicked.vz)).toBeGreaterThanOrEqual(5 * MOVE.wallKickTangentKeep - 0.01);
    expect(kicked.jumps).toBe(1);
  });

  it('does not repeat the wall-touch kick while on cooldown', () => {
    const touching = { ...IDLE_STATE, vx: 0, vz: -5, vy: -3, wallCooldown: MOVE.wallCooldown };
    const kicked = stepMovement(touching, intent({ jump: true }), WALL, DT);
    // Falls through to the double jump instead of another wall kick.
    expect(kicked.lastWallKick).toBe(0);
    expect(kicked.jumps).toBe(1);
  });

  it('adds an exit boost when the wall run times out', () => {
    const approaching = { ...IDLE_STATE, vx: 0, vz: -9, vy: -2 };
    let state = run(approaching, 1, intent(), WALL);
    let previous = state;
    let sawAttach = state.wallRun;
    for (let i = 0; i < Math.ceil(MOVE.wallStickDuration / DT) + 2 && sawAttach; i += 1) {
      previous = state;
      state = stepMovement(state, intent(), WALL, DT);
      if (!state.wallRun) sawAttach = false;
    }
    // The last attached step already carries the drag; the detach step adds the
    // exit multiplier, so the detached speed is above the pre-detach speed.
    expect(state.wallRun).toBe(false);
    expect(horizontalSpeed(state)).toBeGreaterThan(horizontalSpeed(previous) * 0.98);
  });
});

describe('wall run goal speed (Titanfall 340 u/s model)', () => {
  const WALL: MoveContext = { grounded: false, wall: { nx: 1, nz: 0 } };

  it('decays an entry boost toward the goal speed, never through it', () => {
    // 11.5 m/s on the wall for a full second.
    const fast = { ...IDLE_STATE, vx: 0, vz: -11.5, vy: -1 };
    const held = run(fast, 60, intent(), WALL);
    const speed = horizontalSpeed(held);
    expect(speed).toBeGreaterThan(MOVE.wallRunSpeed);
    expect(speed).toBeLessThan(11.5);
    // ...and it should still be well above the goal after one second.
    expect(speed).toBeGreaterThan(MOVE.wallRunSpeed + 0.3);
  });

  it('accelerates a slow wall run up to the goal speed', () => {
    const slow = { ...IDLE_STATE, vx: 0, vz: -5, vy: -1 };
    const held = run(slow, 60, intent(), WALL);
    expect(horizontalSpeed(held)).toBeGreaterThan(5);
    expect(horizontalSpeed(held)).toBeLessThanOrEqual(MOVE.wallRunSpeed + 1e-6);
  });

  it('speedScale lifts the wall-run goal past the sober goal speed (stim)', () => {
    // Stim multiplier: a slow attach must now converge on 8 * 1.35 = 10.8.
    const slow = { ...IDLE_STATE, vx: 0, vz: -5, vy: -1 };
    const held = run(slow, 120, intent({ speedScale: 1.35 }), WALL);
    const speed = horizontalSpeed(held);
    expect(speed).toBeGreaterThan(MOVE.wallRunSpeed + 1);
    expect(speed).toBeLessThanOrEqual(MOVE.wallRunSpeed * 1.35 + 1e-6);
  });

  it('speedScale raises the hard ceiling so the stim can break maxSpeed', () => {
    // A fast entry (above even the scaled goal) must not be clamped back to
    // the sober 11.2 ceiling while the stim runs.
    const fast = { ...IDLE_STATE, vx: 0, vz: -12.5, vy: -1 };
    const held = run(fast, 30, intent({ speedScale: 1.35 }), WALL);
    const speed = horizontalSpeed(held);
    expect(speed).toBeGreaterThan(MOVE.maxSpeed);
    expect(speed).toBeLessThanOrEqual(MOVE.maxSpeed * 1.35 + 1e-6);
  });

  it('keeps the incoming speed inside the window, but cannot stack the kick', () => {
    const fast = { ...IDLE_STATE, vx: 0, vz: -11, vy: -1 };
    const attached = run(fast, 1, intent(), WALL);
    const kicked = stepMovement(attached, intent({ jump: true }), WALL, DT);
    // No wall friction yet, so the kick keeps the untouched tangent. What it
    // may not do is add the whole outward impulse on top: a kick is a
    // redirect, so the result stops at arrival * wallKickBoost (or maxSpeed).
    expect(horizontalSpeed(kicked)).toBeGreaterThanOrEqual(horizontalSpeed(attached));
    expect(horizontalSpeed(kicked)).toBeLessThanOrEqual(
      Math.min(MOVE.maxSpeed, horizontalSpeed(attached) * MOVE.wallKickBoost) + 1e-6,
    );
    expect(Math.abs(kicked.vz)).toBeGreaterThan(9.5);
  });

  it('bleeds more of an early kick when the kick lands late', () => {
    // Inside the normal wall-run range, clear of the ceiling: the only
    // difference between the two kicks is the friction the wall applied while
    // the pilot waited.
    const fast = { ...IDLE_STATE, vx: 0, vz: -9.2, vy: -1 };
    const early = stepMovement(run(fast, 1, intent(), WALL), intent({ jump: true }), WALL, DT);
    const rest = { ...run(fast, 1, intent(), WALL), wallCooldown: 0 };
    const lateOnWall = run({ ...rest, wallRun: true, wallTime: 0.5 }, 12, intent(), WALL);
    const late = stepMovement(lateOnWall, intent({ jump: true }), WALL, DT);
    expect(horizontalSpeed(late)).toBeLessThan(horizontalSpeed(early));
  });

  it('does not let a kick jump the pilot at the ceiling', () => {
    // A run at the goal speed: the kick may add at most wallKickBoost to what
    // the pilot arrived with, which is what stopped the speed number from
    // teleporting 8 -> 13 on every kick.
    const running = run({ ...IDLE_STATE, vz: -MOVE.wallRunSpeed, vy: -1 }, 2, intent(), WALL);
    const kicked = stepMovement(running, intent({ jump: true, wishZ: -1 }), WALL, DT);
    expect(horizontalSpeed(kicked)).toBeLessThanOrEqual(
      horizontalSpeed(running) * MOVE.wallKickBoost + 1e-6,
    );
    expect(horizontalSpeed(kicked)).toBeLessThan(MOVE.maxSpeed - 1);
  });
});

describe('same-wall lock (TTF2 flat-wall rule)', () => {
  const WALL_A: MoveContext = {
    grounded: false,
    wall: { nx: 1, nz: 0, id: 'straight-east:nx', curved: false },
  };
  const WALL_B: MoveContext = {
    grounded: false,
    wall: { nx: 0, nz: 1, id: 'straight-west:pz', curved: false },
  };
  /** Airborne, fast, ready to attach to whatever wall the context offers. */
  const flying = (): MoveState => ({ ...IDLE_STATE, vz: -9, vy: -3 });

  it('locks the same flat wall right after a run ends', () => {
    const attached = run(flying(), 6, intent(), WALL_A);
    expect(attached.wallRun).toBe(true);
    const kicked = stepMovement(attached, intent({ jump: true }), WALL_A, DT);
    expect(kicked.wallLockTime).toBeCloseTo(MOVE.wallSameWallLock, 3);
    expect(kicked.wallLockId).toBe('straight-east:nx');

    // Cooldown alone no longer reopens the wall: the identity lock holds.
    const retry = run({ ...kicked, wallCooldown: 0, vy: -3 }, 6, intent(), WALL_A);
    expect(retry.wallRun).toBe(false);

    // A DIFFERENT wall is unaffected — wall-to-wall chains keep working.
    const other = run({ ...kicked, wallCooldown: 0, vy: -3 }, 6, intent(), WALL_B);
    expect(other.wallRun).toBe(true);
  });

  it('expires after the lock window', () => {
    const attached = run(flying(), 6, intent(), WALL_A);
    const kicked = stepMovement(attached, intent({ jump: true }), WALL_A, DT);
    const waited = run(
      { ...kicked, wallCooldown: 0 },
      Math.ceil(MOVE.wallSameWallLock / DT) + 2,
      intent(),
      AIRBORNE,
    );
    expect(waited.wallLockTime).toBe(0);
    const again = run({ ...waited, vy: -3 }, 6, intent(), WALL_A);
    expect(again.wallRun).toBe(true);
  });

  it('never applies to curved walls', () => {
    // Concave face of the SW curve at 45 degrees: a genuinely diagonal normal.
    const CURVE: MoveContext = {
      grounded: false,
      wall: { nx: -0.7071, nz: -0.7071, id: 'curve-north', curved: true },
    };
    const moving = { ...IDLE_STATE, vx: 8, vz: 0, vy: -3 };
    const attached = run(moving, 6, intent(), CURVE);
    expect(attached.wallRun).toBe(true);
    const kicked = stepMovement(attached, intent({ jump: true }), CURVE, DT);
    // No lock was set: the kick leaves wallLockId untouched.
    expect(kicked.wallLockId).toBe('');

    // Even a pre-existing lock on the curve key cannot block it.
    const locked = run({ ...kicked, wallCooldown: 0, vy: -3, wallLockId: 'curve-north', wallLockTime: MOVE.wallSameWallLock }, 6, intent(), CURVE);
    expect(locked.wallRun).toBe(true);
  });

  it('a wall touch kick locks the wall too', () => {
    const touching = { ...IDLE_STATE, vz: -5, vy: -3 };
    const kicked = stepMovement(touching, intent({ jump: true }), WALL_A, DT);
    expect(kicked.lastWallKick).toBe(1);
    expect(kicked.wallLockId).toBe('straight-east:nx');
    expect(kicked.wallLockTime).toBeCloseTo(MOVE.wallSameWallLock, 3);
  });
});

describe('curved wall level data', () => {
  // The range ships one arc, hugging the west side of arena B: centre (-11,-12),
  // body 3.5..4.1 m, sweeping 90..270 degrees so its mouth faces east.
  const wall = CURVED_WALLS[0]!;
  const C = wall.center;

  it('spans a full half circle, not a quarter', () => {
    const span = wall.a1 - wall.a0;
    expect(span).toBeCloseTo(Math.PI, 6);
    expect(span * wall.innerR).toBeGreaterThan(10);
  });

  it('reads the concave face radially with a curve identity', () => {
    // 0.4 m inside the inner face, due south of the centre (arc angle 90 deg
    // is inside the [90, 270) sweep): the normal points back at the centre.
    const probe = probeWall([C[0], 2, C[1] + (wall.innerR - 0.4)]);
    expect(probe).not.toBeNull();
    expect(probe?.curved).toBe(true);
    expect(probe?.id).toBe('curve-arena-b');
    expect(probe?.nx).toBeCloseTo(0, 3);
    expect(probe?.nz).toBeCloseTo(-1, 3);
  });

  it('reads the convex face from outside the bowl', () => {
    // 0.4 m south of the outer face (arc angle 90 deg): normal points away.
    const probe = probeWall([C[0], 2, C[1] + wall.outerR + 0.4]);
    expect(probe?.curved).toBe(true);
    expect(probe?.nx).toBeCloseTo(0, 6);
    expect(probe?.nz).toBeCloseTo(1, 6);
  });

  it('leaves the mouth open', () => {
    // Due east of the centre is outside the [90, 270) sweep, so running into
    // the mouth never reads the back of it as a wall.
    expect(probeWall([C[0] + 5, 2, C[1]])).toBeNull();
  });

  it('still reports plain box identities for flat walls', () => {
    // West tower's +X face is at x = -9; probe 0.3 m off it.
    const probe = probeWall([-8.7, 2, 14]);
    expect(probe?.curved).toBe(false);
    expect(probe?.id).toBe('tower-west:px');
  });

  it('blocks hitscan on both faces of the curve', () => {
    // From the centre outward (-Z) the inner face is 3.5 m away; a shot fired
    // back in from outside lands on the outer face.
    const inner = raycastLevel([C[0], 2, C[1]], [0, 0, -1]);
    expect(inner).not.toBeNull();
    expect(inner!.distance).toBeCloseTo(wall.innerR, 1);
    // From outside the bowl (north of its apex) the shot stops on the outer
    // face, 4.1 m out from the centre.
    const outer = raycastLevel([C[0], 2, C[1] - 6], [0, 0, 1]);
    expect(outer).not.toBeNull();
    expect(outer!.distance).toBeCloseTo(6 - wall.outerR, 1);
  });
});

describe('pilot range geometry', () => {
  it('spawns above the floor with headroom', () => {
    const floor = LEVEL_BOXES.find((entry) => entry.key === 'floor-south');
    expect(floor).toBeDefined();
    const floorTop = (floor?.center[1] ?? 0) + (floor?.half[1] ?? 0);
    expect(PLAYER_SPAWN.y).toBeGreaterThan(floorTop);
    // The spawn sits behind the staging gate, at the +Z end of the range.
    expect(PLAYER_SPAWN.z).toBeGreaterThan(20);
  });

  it('detects a straight wall from alongside it', () => {
    // The west tower is 4 m thick and sits at x = -11, so its +X face is at
    // x = -9; a pilot 0.3 m off that face is within probe reach.
    const probe = probeWall([-8.7, 2, 14]);
    expect(probe).not.toBeNull();
    expect(Math.abs(probe?.nx ?? 0)).toBeGreaterThan(0.9);
  });

  it('keeps one long range with four perimeter walls', () => {
    const arena = LEVEL_BOXES.filter((entry) => entry.key.startsWith('wall-'));
    expect(arena).toHaveLength(4);
    // 30 m wide, 56 m deep: the long axis is Z, and that is what the beat chain
    // needs (spawn -> arena A -> trench -> arena B -> finale).
    const west = LEVEL_BOXES.find((entry) => entry.key === 'wall-west');
    const north = LEVEL_BOXES.find((entry) => entry.key === 'wall-north');
    // west wall runs the full depth (28 m half), north wall the full width (15).
    expect(west!.half[2]).toBeCloseTo(28, 6);
    expect(north!.half[0]).toBeCloseTo(15, 6);
  });

  it('ignores low geometry that only reaches the knees', () => {
    // The 1 m entry wall tops out below chest height, so its face is never a
    // wall-run surface.
    expect(probeWall([1, 0.95, 16.7])).toBeNull();
  });

  it('hits the floor with a downward hitscan', () => {
    // Clear column in arena A, west of the crates.
    const hit = raycastLevel([12, 2, 6], [0, -1, 0]);
    expect(hit).not.toBeNull();
    expect(hit?.distance).toBeCloseTo(2, 3);
    expect(hit?.ny).toBeCloseTo(1, 5);
  });

  it('hits level geometry along the spawn view direction', () => {
    const eye: readonly [number, number, number] = [PLAYER_SPAWN.x, PLAYER_SPAWN.y + 0.72, PLAYER_SPAWN.z];
    const hit = raycastLevel(eye, [0, 0, -1]);
    expect(hit).not.toBeNull();
    expect(hit?.distance).toBeGreaterThan(1);
    expect(hit?.point[2]).toBeLessThan(eye[2]);
  });
});
