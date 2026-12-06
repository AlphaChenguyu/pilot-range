/**
 * Pilot movement state machine: ground / slide / air / wall-contact / wall-run,
 * with double jump and wall kick. Tuned after Titanfall 2's pilot movement:
 *
 * - slide is a speed-preserving commitment that cancels into a jump and can be
 *   chained again on landing (slide hop),
 * - a wall run keeps the speed you arrive with and, once past the ~4 frame
 *   kick window, converges on a goal speed a little under sprint rather than
 *   bleeding to zero; the entry boost is a nudge (+6% of a sub-goal approach,
 *   never past the goal itself), not a spike,
 * - leaving a wall 闁?by time-out or by jump 闁?keeps your travel speed and
 *   aims it along the wall normal plus your travel direction, with the kick's
 *   outward impulse bounded so a kick cannot throw the pilot at the ceiling
 *   speed,
 * - a wall you merely touch can be kicked without a full wall run,
 * - a wall run is a forward commitment: attaching needs input that is not
 *   pulling off the wall and a body facing roughly the way the run will go,
 *   and the run ends the moment the commitment does 闁?input that fights the
 *   direction of travel drops the run, and so does turning the CAMERA away
 *   from it (there is no backwards wall slide, with or without a key held),
 * - ending a run on a FLAT wall locks that same wall for wallSameWallLock
 *   seconds (TTF2: "no re-running the same flat wall right away"); curved
 *   walls are exempt from the lock and accept their diagonal normals,
 * - air control is a speed source, not just a heading: a small along-wish
 *   budget (airWishBudget) turns a sideways press into a longer velocity
 *   vector, so a kick can be converted into forward momentum,
 * - a landing keeps the speed you arrived with for landMomentumWindow, so
 *   chains survive touchdown instead of being ground to sprint speed.
 *
 * Pure functions only. `stepMovement` consumes a normalised intent plus the
 * collision facts the caller resolved (grounded, wall normal) and returns the
 * next velocity state. The plugin turns that into a `moveAndSlide` displacement.
 */

export const MOVE = Object.freeze({
  walkSpeed: 5.8,
  sprintSpeed: 8.6,
  groundAccel: 62,
  /**
   * Pull toward the wish direction when it fights the current momentum (a
   * strafe flip, or pushing back against a run). Reusing the plain
   * acceleration here let the pilot swing through a wide arc and keep
   * sideways drift, which reads as ice on left/right input.
   */
  groundBrake: 135,
  /**
   * Short-key friction. Linear: a sprinting pilot (8.6 m/s) coasts 3.4 m and
   * takes 0.78 s to stop at 11, which feels like skating — 17 brings that to
   * ~2.2 m / 0.5 s while still letting a released key settle forward.
   */
  groundFriction: 17,
  /**
   * Air control below the sprint cap: a plain seek toward the wish direction,
   * so a jump from a standstill still steers instead of hanging dead. It is
   * only used while slower than sprint — at or above it, seeking a
   * perpendicular wish would take speed away (a chord is shorter than an arc)
   * and cancel the strafe gain, so the budget below is the only force up there.
   */
  airAccel: 5,
  /**
   * Air strafe (Quake/Source "air accel"), and the reason the pilot can build
   * speed without a wall: the pilot may add at most this much speed *along the
   * wish direction*. That small budget is the whole trick — when the input is
   * nearly perpendicular to the velocity, the sliver that gets added is
   * perpendicular too, so the vector grows in length while it turns. Line the
   * input up with travel and the budget is spent instantly, which is why the
   * gain needs a continuous mouse turn: exactly the skill the tutorial teaches.
   *
   * 1.15 m/s is ~12% of sprint speed, i.e. Source's 30 ups against a 250 ups
   * base.
   */
  airWishBudget: 1.15,
  /** Rate limit on the budget, m/s^2 (0.43 m/s per 60 Hz frame). */
  airStrafeAccel: 26,
  /**
   * Landing momentum window. Grinding the landed speed straight back down to
   * sprint speed (62 m/s^2 eats a 3 m/s surplus in 0.05 s / half a metre) is
   * what severed every chain: wall kick → land → speed gone. For this long
   * after touching down, the excess speed only bleeds through `landFriction`,
   * so a landing is something you can act on instead of a full stop.
   */
  landMomentumWindow: 0.3,
  /** Speed bleed during that window, m/s per second. */
  landFriction: 1.2,
  /**
   * Hard ceiling on horizontal speed. Wall entry boosts, wall kicks and slide
   * hops all feed into the same momentum, so without a ceiling a player could
   * chain wall kicks forever and keep adding speed. 11.2 m/s is ~1.3x sprint:
   * fast enough to reward a chain, close enough to the wall-run goal that a
   * kick reads as a push rather than a teleport. (It used to be 13, which is
   * where the "the numbers jump" feel came from.)
   */
  maxSpeed: 11.2,
  /** Lower gravity plus a matching jump impulse keeps the same apex but far
   *  more hang time: pilot jumps should float, not snap. */
  gravity: 16.5,
  jumpVelocity: 6.9,
  doubleJumpVelocity: 6.2,
  doubleJumpHorizontalBoost: 1.12,

  // Slide
  /** Entering a slide accelerates instead of merely preserving speed. */
  slideEnterBoost: 1.1,
  slideBoost: 11.6,
  slideMinSpeed: 6,
  /** A slide is a commitment that barely bleeds speed: <10% per second. */
  slideFriction: 0.1,
  slideDuration: 1.35,
  slideCancelWindow: 0.28,
  /**
   * Hard cap on a forced slide (canStand false, e.g. under the slide gate).
   * The forced crouch must never become permanent: past this the slide ends
   * and the capsule grows back, letting the KCC depenetrate.
   */
  slideForcedCap: 2.5,
  slideSteer: 0.35,
  /** Slide -> jump keeps the slide speed and sharpens it: the slide hop. */
  slideJumpSpeedBoost: 1.06,
  /** The hop boost stops applying above this speed so hops cannot stack. */
  slideHopBoostLimit: 10.3,

  // Wall run
  wallMinSpeed: 3.6,
  wallStickDuration: 2.1,
  wallGravityScale: 0.14,
  wallFallSpeed: -2.4,
  /**
   * Titanfall-2 height lock: vertical velocity is zeroed at attach and
   * gravity is fully suspended for this long — the run happens in a
   * horizontal plane at attach height.
   */
  wallHoldTime: 0.65,
  /** After the hold, gravity ramps in over this window instead of snapping. */
  wallGravityRamp: 0.35,
  /**
   * The speed a wall run converges on. Titanfall's number is 340 u/s, which is
   * exactly sprint speed; here it sits a little BELOW sprint (8.0 vs 8.6) on
   * purpose. A wall run then reads as a controlled glide instead of a speed
   * spike: arriving at sprint you sag ~0.3 m/s over the first second instead of
   * being yanked up, and a kick leaves from a lower base. Above it you
   * decelerate toward the goal, below it the wall accelerates you up to it.
   */
  wallRunSpeed: 8,
  /** Rate of the above-goal deceleration; small on purpose so an entry boost
   *  survives most of the run instead of sagging back to sprint in ~0.2 s. */
  wallFriction: 0.7,
  /** Below-goal wall acceleration, m/s^2. 9 (was 14) so a slow attach is pulled
   *  up over ~0.3 s instead of snapping to the goal inside two frames. */
  wallAccel: 9,
  /**
   * Wall kick window: a jump within the first ~4 frames of contact happens
   * before wall friction kicks in, which is why a well-timed kick leaves with
   * the whole speed the pilot arrived with (the outward push is fitted inside
   * the wallKickBoost budget below).
   */
  wallKickWindow: 0.07,
  /**
   * Speed multiplier applied the instant a wall run attaches. It only applies
   * below the goal speed, so the worst-case jump is goal * (boost - 1) — with
   * 1.06 that is ~0.5 m/s off a 8 m/s run. (1.22 used to add 1.9 m/s in a
   * single frame, which is what made attaching feel like a jolt.)
   */
  wallEntryBoost: 1.06,
  /** Speed multiplier applied when a wall run ends by time-out. */
  wallExitBoost: 1.04,
  wallCooldown: 0.32,
  wallAirSteer: 0.25,
  /**
   * Reverse-input drop. A wall run is a forward commitment: pressing against
   * the direction of travel (holding S, or turning the camera around and
   * holding W) peels the pilot off the wall instead of letting the run carry
   * them backwards. Cosine threshold, so anything past ~110 degrees counts.
   */
  wallReverseDrop: 0.35,
  /**
   * Look-away drop, the camera half of the same commitment. Input alone is not
   * enough: turn the view around and hold nothing (or hold S, which reads as
   * "forward" once the camera flipped) and the old rule happily kept carrying
   * the pilot along the wall backwards. The run direction is the velocity, so
   * the camera has to keep pointing down it: past a look over the shoulder
   * (cosine -0.05 is ~93 degrees) for wallFacingDropTime, the pilot peels off.
   * The short dwell keeps a flick of the mouse from ending a run.
   */
  wallFacingDropDot: -0.05,
  /** How long the view may stay turned away before the run peels, seconds. */
  wallFacingDropTime: 0.12,
  /**
   * Attach swing, seconds. A head-on press onto a curve starts the run at
   * right angles to where the pilot is looking, and the tangent keeps rotating
   * from there — without this window the camera rule would peel a legitimate
   * bowl entry after two frames, before the player could ever swing the view
   * onto the new direction. The commitment rule starts once the swing is over.
   */
  wallLookGrace: 0.35,
  /**
   * Attach gate: how far the input may point away from the wall while still
   * grabbing it. 0.5 means "up to ~60 degrees off the surface" — a press that
   * is clearly pulling off the wall never starts a run.
   */
  wallPushOffTolerance: 0.5,
  /** Attach gate: minimum along-wall travel before the facing check applies. */
  wallFacingTravel: 1,
  /** Attach gate: facing aligned this much against travel = backpedalling. */
  wallFacingDot: -0.2,
  /** Attach gate: looking this far away from the wall while pressing into it
   *  (head-on backpedal) never starts a run. */
  wallLookAway: 0.5,
  /**
   * TTF2 flat-wall rule: within this many seconds of running a flat wall you
   * cannot attach to that SAME wall again (kick off it, land, jump back —
   * refused). Curved walls are exempt: their tangent keeps rotating, so the
   * surface never reads as "the same run" the way a flat wall does.
   */
  wallSameWallLock: 2.5,

  // Kicks
  /**
   * Outward impulse of a wall kick. 5.6 (was 7.4): it shapes the ANGLE the
   * pilot leaves at, not the speed — settleKick() scales the whole vector back
   * into the wallKickBoost budget, so the impulse trades tangent for
   * separation instead of adding 7.4 m/s on top of the run.
   */
  wallJumpOut: 5.6,
  wallJumpUp: 7.2,
  /** Tangent speed retained on a wall kick. 1.0 = keep what you had, no free
   *  speed on top (1.06 was a hidden +6% every kick). */
  wallKickTangentKeep: 1,
  /** How much the wish direction bends a kick along the wall. This is added
   *  tangent speed in a single frame, so it stays small: 0.9 (was 3.2, which
   *  added a whole 3 m/s if W was held). */
  wallKickSteer: 0.9,
  /**
   * A kick is a redirect with an outward push, not a speed source: the vector
   * it produces may exceed the arrival speed by at most this fraction (with
   * wallRunSpeed as the floor, so a kick off a crawl still hands back a usable
   * speed). Without this the outward impulse was simply added on top of the
   * tangent, and every kick jumped 3-5 m/s inside one frame.
   */
  wallKickBoost: 1.06,
  /** A mere wall touch kicks slightly weaker than a full wall run. */
  contactKickOut: 5,
  contactKickUp: 6.2,
});

export interface MoveIntent {
  /** World-space horizontal wish direction (unit length or zero). */
  readonly wishX: number;
  readonly wishZ: number;
  /** True while the sprint key is held. */
  readonly sprint: boolean;
  /** Edge-triggered jump. */
  readonly jump: boolean;
  /** Edge-triggered crouch. */
  readonly crouchPressed: boolean;
  /** Held crouch. */
  readonly crouchHeld: boolean;
  /**
   * Perk/stim multiplier on the momentum envelope. Defaults to 1 everywhere
   * that does not set it, so movement tests and the shipped game are
   * byte-identical. It scales the ground target speed AND the whole momentum
   * chain — the wall-run goal, kick budgets, slide hop and the hard ceiling —
   * so a stimmed pilot can break past the sober max speed on a wall run.
   */
  readonly speedScale?: number;
}

export interface MoveContext {
  readonly grounded: boolean;
  /**
   * Grounded state on the previous step. Used only to spot a touchdown so the
   * landing momentum window can open. Defaults to true, i.e. "already on the
   * ground", which is the conservative reading for a caller that has no history.
   */
  readonly wasGrounded?: boolean;
  /**
   * Outward normal of a nearby wall, or null when airborne in open space.
   * `id` is the wall face's stable identity (drives the flat-wall same-wall
   * lock); `curved` marks a curved surface, which is exempt from that lock
   * and from the box-corner (diagonal normal) rejection.
   */
  readonly wall: {
    readonly nx: number;
    readonly nz: number;
    readonly id?: string;
    readonly curved?: boolean;
  } | null;
  /**
   * Horizontal look direction (unit length) when the caller has a camera.
   * Wall-run attach uses it to tell "running along the wall" from
   * "backpedalling into the wall": a pilot who is travelling along a surface
   * while facing the other way must not get a run. Optional so pure callers
   * and tests can omit it (no facing check then).
   */
  readonly facing?: { readonly x: number; readonly z: number };
  /**
   * Whether standing height (1.8 m) fits under the current ceiling. Defaults
   * to true. While false, a slide cannot end and cannot jump out — the pilot
   * stays crouched until there is headroom again (e.g. under the slide gate).
   */
  readonly canStand?: boolean;
}

export interface MoveState {
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** Jumps consumed since last touching the ground (0..2). */
  readonly jumps: number;
  readonly sliding: boolean;
  readonly slideTime: number;
  readonly slideDirX: number;
  readonly slideDirZ: number;
  readonly wallRun: boolean;
  readonly wallTime: number;
  readonly wallCooldown: number;
  readonly wallNormalX: number;
  readonly wallNormalZ: number;
  /** Remaining landing momentum window, seconds (0 = ground friction is normal). */
  readonly landTimer: number;
  /** 1 for the single step in which a wall kick happened (HUD/audio hook). */
  readonly lastWallKick: number;
  /** 1 for the single step in which a wall run attached (HUD/audio hook). */
  readonly lastWallAttach: number;
  /** Remaining same-flat-wall re-attach lock, seconds (0 = free). */
  readonly wallLockTime: number;
  /** Wall face the lock applies to ('' = none). */
  readonly wallLockId: string;
  /** How long the camera has been turned away from the run direction, seconds. */
  readonly wallLookTime: number;
}

export const IDLE_STATE: MoveState = Object.freeze({
  vx: 0,
  vy: 0,
  vz: 0,
  jumps: 0,
  sliding: false,
  slideTime: 0,
  slideDirX: 0,
  slideDirZ: 0,
  wallRun: false,
  wallTime: 0,
  wallCooldown: 0,
  wallNormalX: 0,
  wallNormalZ: 0,
  landTimer: 0,
  lastWallKick: 0,
  lastWallAttach: 0,
  wallLockTime: 0,
  wallLockId: '',
  wallLookTime: 0,
});

export function horizontalSpeed(state: MoveState): number {
  return Math.hypot(state.vx, state.vz);
}

/** Redirect velocity toward `wish` without exceeding the target speed. */
function accelerate(
  vx: number,
  vz: number,
  wishX: number,
  wishZ: number,
  targetSpeed: number,
  accel: number,
  dt: number,
): readonly [number, number] {
  const desiredX = wishX * targetSpeed;
  const desiredZ = wishZ * targetSpeed;
  const deltaX = desiredX - vx;
  const deltaZ = desiredZ - vz;
  const deltaLength = Math.hypot(deltaX, deltaZ);
  const maxDelta = accel * dt;
  if (deltaLength <= maxDelta || deltaLength < 1e-6) return [desiredX, desiredZ];
  return [vx + (deltaX / deltaLength) * maxDelta, vz + (deltaZ / deltaLength) * maxDelta];
}

function applyFriction(vx: number, vz: number, friction: number, dt: number): readonly [number, number] {
  const speed = Math.hypot(vx, vz);
  if (speed < 1e-4) return [0, 0];
  const next = Math.max(0, speed - friction * dt);
  return [(vx * next) / speed, (vz * next) / speed];
}

/** Rescale a horizontal velocity to `target` speed, preserving direction. */
function scaleTo(vx: number, vz: number, target: number): readonly [number, number] {
  const speed = Math.hypot(vx, vz);
  if (speed < 1e-4) return [vx, vz];
  return [(vx * target) / speed, (vz * target) / speed];
}

/**
 * Bound a wall kick's horizontal speed. The kick composes an outward impulse
 * with the retained tangent, and that sum used to be handed back as-is: one
 * frame after a 8.6 m/s run the pilot was at 12-13 m/s, which reads as the
 * number teleporting. A kick is a redirect, so the result may only exceed the
 * arrival speed by wallKickBoost; the wallRunSpeed floor keeps a kick off a
 * crawl from handing back a crawl.
 */
function settleKick(
  vx: number,
  vz: number,
  arrival: number,
  ceiling: number,
): readonly [number, number] {
  const cap = Math.min(
    ceiling,
    Math.max(arrival, MOVE.wallRunSpeed) * MOVE.wallKickBoost,
  );
  return Math.hypot(vx, vz) > cap ? scaleTo(vx, vz, cap) : [vx, vz];
}

/**
 * One step of pilot locomotion.
 *
 * Order is part of the feel contract:
 * slide entry/decay -> ground friction -> jump resolution (wall kick / slide hop
 * / wall-touch kick / double jump) -> wall run (drag, tangent, exit boost) ->
 * air control -> gravity -> wall attach.
 */
export function stepMovement(
  state: MoveState,
  intent: MoveIntent,
  context: MoveContext,
  dt: number,
): MoveState {
  if (!(dt > 0)) return state;

  let vx = state.vx;
  let vy = state.vy;
  let vz = state.vz;
  let jumps = state.jumps;
  let sliding = state.sliding;
  let slideTime = state.slideTime;
  let slideDirX = state.slideDirX;
  let slideDirZ = state.slideDirZ;
  let wallRun = state.wallRun;
  let wallTime = state.wallTime;
  let wallCooldown = Math.max(0, state.wallCooldown - dt);
  let wallNormalX = state.wallNormalX;
  let wallNormalZ = state.wallNormalZ;
  let landTimer = Math.max(0, state.landTimer - dt);
  let lastWallKick = 0;
  let lastWallAttach = 0;
  let wallLockTime = Math.max(0, state.wallLockTime - dt);
  let wallLockId = state.wallLockId;
  let wallLookTime = state.wallLookTime;

  /**
   * TTF2 flat-wall rule: ending an interaction with a flat wall (kick, peel,
   * time-out) locks THAT face for a few seconds. Curved walls never lock.
   */
  const lockCurrentWall = () => {
    const w = context.wall;
    if (w !== null && w.id !== undefined && w.id !== '' && w.curved !== true) {
      wallLockId = w.id;
      wallLockTime = MOVE.wallSameWallLock;
    }
  };

  const wishLength = Math.hypot(intent.wishX, intent.wishZ);
  const hasWish = wishLength > 1e-4;
  const wishX = hasWish ? intent.wishX / wishLength : 0;
  const wishZ = hasWish ? intent.wishZ / wishLength : 0;
  const grounded = context.grounded;
  const canStand = context.canStand ?? true;
  /**
   * Stim (and the fleetfoot perk) scale the whole momentum envelope, not just
   * the ground target: the wall-run goal, the kick budgets and the hard
   * ceiling all stretch by the same factor, so a drugged-up pilot can break
   * past the sober max speed on a wall run. Default 1 reproduces the tuned
   * numbers exactly.
   */
  const scale = intent.speedScale ?? 1;
  const ceiling = MOVE.maxSpeed * scale;
  const wallGoal = MOVE.wallRunSpeed * scale;

  if (grounded) {
    jumps = 0;
    wallRun = false;
    wallTime = 0;
    wallCooldown = 0;
    // Touchdown above sprint speed opens the landing momentum window. The
    // incoming state carries the speed the pilot actually arrived with, since
    // this step's velocity is about to be ground-handled.
    if (!(context.wasGrounded ?? true) && horizontalSpeed(state) > MOVE.sprintSpeed) {
      landTimer = MOVE.landMomentumWindow;
    }
    if (
      sliding &&
      !intent.crouchHeld &&
      slideTime > MOVE.slideCancelWindow &&
      (canStand || slideTime >= MOVE.slideForcedCap)
    ) {
      sliding = false;
    }
  } else if (sliding) {
    // Slides do not survive leaving the ground; airborne keeps the momentum.
    sliding = false;
  }

  // Slide entry: crouch while grounded and already moving fast enough.
  if (grounded && !sliding && intent.crouchPressed && horizontalSpeed(state) > 4.6) {
    sliding = true;
    slideTime = 0;
    const speed = Math.hypot(vx, vz);
    // A slide follows the momentum you already had, never the wish direction:
    // crouching mid-run while holding back must not turn it into a backslide.
    const dirX = speed > 1e-4 ? vx / speed : hasWish ? wishX : 0;
    const dirZ = speed > 1e-4 ? vz / speed : hasWish ? wishZ : 0;
    slideDirX = dirX;
    slideDirZ = dirZ;
    const boosted = Math.max(speed * MOVE.slideEnterBoost, MOVE.slideBoost);
    vx = dirX * boosted;
    vz = dirZ * boosted;
  }

  if (sliding) {
    slideTime += dt;
    // Steering authority is deliberately low; a slide is a commitment. Counter
    // input is ignored outright, so facing forward and holding S cannot rotate
    // the slide into a backward slide.
    if (hasWish && wishX * slideDirX + wishZ * slideDirZ > 0) {
      slideDirX += (wishX - slideDirX) * MOVE.slideSteer * dt;
      slideDirZ += (wishZ - slideDirZ) * MOVE.slideSteer * dt;
      const dirLength = Math.hypot(slideDirX, slideDirZ);
      if (dirLength > 1e-4) {
        slideDirX /= dirLength;
        slideDirZ /= dirLength;
      }
    }
    const speed = Math.hypot(vx, vz);
    const decayed = Math.max(MOVE.slideMinSpeed, speed * Math.exp(-MOVE.slideFriction * dt));
    vx = slideDirX * decayed;
    vz = slideDirZ * decayed;
    // Duration does not force a stand-up under a low ceiling: the pilot keeps
    // sliding at the floor speed until the headroom check passes — but never
    // past the forced cap, so a slide can never get stuck permanently.
    if (slideTime >= MOVE.slideDuration && (canStand || slideTime >= MOVE.slideForcedCap)) {
      sliding = false;
    }
  } else if (grounded) {
    const baseTarget = intent.sprint ? MOVE.sprintSpeed : MOVE.walkSpeed;
    const targetSpeed = baseTarget * (intent.speedScale ?? 1);
    const carried = Math.hypot(vx, vz);
    if (landTimer > 0 && carried > targetSpeed) {
      // Landing window: the excess speed bleeds slowly instead of being pulled
      // to sprint speed at 62 m/s^2. Steering is still at full authority, but
      // it steers the speed the pilot landed with — so a wall kick or a slide
      // hop can be turned into the next move instead of dying on touchdown.
      // Pushing against your own momentum still brakes: only a forward-ish
      // press keeps the landing speed.
      const [fx, fz] = applyFriction(vx, vz, MOVE.landFriction, dt);
      if (hasWish) {
        const speed = Math.hypot(fx, fz);
        const opposing = fx * wishX + fz * wishZ < 0;
        const [nx, nz] = accelerate(
          fx,
          fz,
          wishX,
          wishZ,
          opposing ? targetSpeed : Math.max(targetSpeed, speed),
          opposing ? MOVE.groundBrake : MOVE.groundAccel,
          dt,
        );
        vx = nx;
        vz = nz;
      } else {
        vx = fx;
        vz = fz;
      }
    } else if (hasWish) {
      // Turning against your own momentum brakes harder than a straight-line
      // acceleration: a strafe flip should bite immediately instead of
      // arcing sideways through the turn.
      const opposing = vx * wishX + vz * wishZ < 0;
      const accel = opposing ? MOVE.groundBrake : MOVE.groundAccel;
      const [nx, nz] = accelerate(vx, vz, wishX, wishZ, targetSpeed, accel, dt);
      vx = nx;
      vz = nz;
    } else {
      const [nx, nz] = applyFriction(vx, vz, MOVE.groundFriction, dt);
      vx = nx;
      vz = nz;
    }
  }

  // Jump priority: wall-run kick -> slide/ground jump -> wall-touch kick ->
  // double jump. A crouched pilot under a low ceiling cannot jump at all:
  // every branch grows the capsule back to standing height.
  if (intent.jump && canStand) {
    if (wallRun) {
      const nx = wallNormalX;
      const nz = wallNormalZ;
      const tangentX = -nz;
      const tangentZ = nx;
      const arrival = Math.hypot(vx, vz);
      const along = vx * tangentX + vz * tangentZ;
      const steer = hasWish ? (wishX * tangentX + wishZ * tangentZ) * MOVE.wallKickSteer : 0;
      vx = nx * MOVE.wallJumpOut + tangentX * (along * MOVE.wallKickTangentKeep + steer);
      vz = nz * MOVE.wallJumpOut + tangentZ * (along * MOVE.wallKickTangentKeep + steer);
      const [kx, kz] = settleKick(vx, vz, arrival, ceiling);
      vx = kx;
      vz = kz;
      vy = MOVE.wallJumpUp;
      wallRun = false;
      wallTime = 0;
      wallCooldown = MOVE.wallCooldown;
      lockCurrentWall();
      jumps = 1;
      lastWallKick = 1;
    } else if ((grounded || sliding) && canStand) {
      // Slide hop: jumping out of a slide keeps the slide speed and sharpens
      // it, but only while the speed is still moderate — otherwise hopping in
      // and out of slides would compound speed on its own.
      if (sliding) {
        const carried = horizontalSpeed(state);
        const target =
          carried <= MOVE.slideHopBoostLimit
            ? Math.max(carried * MOVE.slideJumpSpeedBoost, MOVE.sprintSpeed)
            : carried;
        const [nx, nz] = scaleTo(vx, vz, Math.min(ceiling, target));
        vx = nx;
        vz = nz;
      }
      vy = MOVE.jumpVelocity;
      sliding = false;
      jumps = 1;
    } else if (context.wall !== null && wallCooldown <= 0) {
      // Wall touch kick: a full wall run is not required to kick off a wall.
      const nx = context.wall.nx;
      const nz = context.wall.nz;
      const tangentX = -nz;
      const tangentZ = nx;
      const arrival = Math.hypot(vx, vz);
      const along = vx * tangentX + vz * tangentZ;
      const steer = hasWish ? (wishX * tangentX + wishZ * tangentZ) * MOVE.wallKickSteer : 0;
      vx = nx * MOVE.contactKickOut + tangentX * (along * MOVE.wallKickTangentKeep + steer);
      vz = nz * MOVE.contactKickOut + tangentZ * (along * MOVE.wallKickTangentKeep + steer);
      const [cx, cz] = settleKick(vx, vz, arrival, ceiling);
      vx = cx;
      vz = cz;
      vy = MOVE.contactKickUp;
      wallCooldown = MOVE.wallCooldown;
      lockCurrentWall();
      jumps = 1;
      lastWallKick = 1;
    } else if (jumps < 2) {
      vy = MOVE.doubleJumpVelocity;
      jumps += 1;
      if (hasWish) {
        vx += wishX * MOVE.sprintSpeed * (MOVE.doubleJumpHorizontalBoost - 1);
        vz += wishZ * MOVE.sprintSpeed * (MOVE.doubleJumpHorizontalBoost - 1);
      }
    }
  }

  if (!grounded) {
    // Reverse input drops the run. The run direction comes from the velocity,
    // so without this a pilot could hold S (or spin the camera and keep
    // holding W) and slide backwards along the wall — the wall would keep
    // feeding speed into a direction the pilot is no longer committing to.
    // TTF2 peels you off instead; it is a drop, not a kick, so no exit boost.
    if (wallRun && context.wall !== null && hasWish) {
      const nx = context.wall.nx;
      const nz = context.wall.nz;
      const tangentX = -nz;
      const tangentZ = nx;
      const along = vx * tangentX + vz * tangentZ;
      const runDir = along < 0 ? -1 : 1;
      const wishAlong = (wishX * tangentX + wishZ * tangentZ) * runDir;
      if (Math.abs(along) > 1e-3 && wishAlong < -MOVE.wallReverseDrop) {
        wallRun = false;
        wallTime = 0;
        wallCooldown = MOVE.wallCooldown;
        lockCurrentWall();
      }
    }
    // Camera commitment, the half input cannot express. The run direction is
    // the velocity, so the view has to keep pointing down it: turning around
    // and holding nothing (or holding S, which the input rule reads as "along
    // the run" once the camera flipped) must not keep sliding the pilot
    // backwards along the wall. A short dwell keeps a mouse flick from ending
    // a run, and the drop is a peel-off, not a kick — no exit boost. The rule
    // is armed only after wallLookGrace, so the attach swing onto a curve is
    // not itself mistaken for looking away.
    if (wallRun && context.wall !== null && context.facing !== undefined) {
      const speed = Math.hypot(vx, vz);
      const facingDot =
        speed > 1e-4 ? (vx * context.facing.x + vz * context.facing.z) / speed : 1;
      const armed = wallTime >= MOVE.wallLookGrace;
      wallLookTime = armed && facingDot < MOVE.wallFacingDropDot ? wallLookTime + dt : 0;
      if (wallLookTime >= MOVE.wallFacingDropTime) {
        wallRun = false;
        wallTime = 0;
        wallCooldown = MOVE.wallCooldown;
        wallLookTime = 0;
        lockCurrentWall();
      }
    } else if (!wallRun) {
      wallLookTime = 0;
    }
    // A wall END or box corner reports a diagonal normal. That is not a
    // wall-run surface: pressing tangent speed into the wedge wedges the
    // KCC (the capsule gets depenetrated into the block and freezes), so a
    // run that slides onto a corner ends immediately. Curved walls report
    // genuinely diagonal normals all the time — exempt by identity.
    if (
      wallRun &&
      (context.wall === null ||
        (context.wall.curved !== true &&
          Math.abs(context.wall.nx) < 0.92 &&
          Math.abs(context.wall.nz) < 0.92))
    ) {
      wallRun = false;
      wallCooldown = MOVE.wallCooldown;
    }
    if (wallRun && context.wall !== null) {
      wallTime += dt;
      const nx = context.wall.nx;
      const nz = context.wall.nz;
      wallNormalX = nx;
      wallNormalZ = nz;

      // TTF2 chain rule: contact with a (possibly perpendicular) wall rotates
      // the whole velocity onto the wall's tangent instead of eating the
      // into-wall component. A 90-degree wall chain keeps its full speed;
      // deleting `into` would zero it — which is exactly the bug that made
      // wall-to-wall transfers feel dead.
      const into = vx * nx + vz * nz;
      if (into > 0) {
        const speed = Math.hypot(vx, vz);
        let tangentX = -nz;
        let tangentZ = nx;
        if (vx * tangentX + vz * tangentZ < 0) {
          tangentX = -tangentX;
          tangentZ = -tangentZ;
        }
        vx = tangentX * speed;
        vz = tangentZ * speed;
      }

      // Wall friction converges on the goal speed (340 u/s ~ sprint speed)
      // instead of bleeding the velocity to zero. Inside the kick window the
      // wall does not bite at all, which is what makes a frame-1 kick pay.
      if (wallTime > MOVE.wallKickWindow) {
        const speed = Math.hypot(vx, vz);
        if (speed > 1e-4) {
          const goal = wallGoal;
          const target =
            speed > goal
              ? goal + (speed - goal) * Math.exp(-MOVE.wallFriction * dt)
              : Math.min(goal, speed + MOVE.wallAccel * dt);
          const [fx, fz] = scaleTo(vx, vz, target);
          vx = fx;
          vz = fz;
        }
      }

      // Steering may only redirect along the direction of travel; it must not
      // reverse the run or drag the speed down.
      if (hasWish) {
        const tangentX = -nz;
        const tangentZ = nx;
        const along = vx * tangentX + vz * tangentZ;
        const wishAlong = wishX * tangentX + wishZ * tangentZ;
        if (along * wishAlong > 0) {
          const targetAlong = Math.sign(along) * Math.max(Math.abs(along), MOVE.walkSpeed);
          vx += tangentX * (targetAlong - along) * MOVE.wallAirSteer;
          vz += tangentZ * (targetAlong - along) * MOVE.wallAirSteer;
        }
      }
      // TTF2 height lock: gravity stays suspended through wallHoldTime, then
      // ramps in over wallGravityRamp so long runs sag at the end instead of
      // sliding down from frame one.
      if (wallTime < MOVE.wallHoldTime) {
        vy = 0;
      } else {
        const ramp = Math.min(
          1,
          (wallTime - MOVE.wallHoldTime) / MOVE.wallGravityRamp,
        );
        vy = Math.max(
          MOVE.wallFallSpeed,
          vy - MOVE.gravity * MOVE.wallGravityScale * ramp * dt,
        );
      }

      if (wallTime >= MOVE.wallStickDuration) {
        // Detaching by time-out still pays a small exit boost.
        const beforeExit = Math.hypot(vx, vz);
        if (beforeExit > 1e-4) {
          const [ex, ez] = scaleTo(vx, vz, Math.min(ceiling, beforeExit * MOVE.wallExitBoost));
          vx = ex;
          vz = ez;
        }
        wallRun = false;
        wallCooldown = MOVE.wallCooldown;
        lockCurrentWall();
      }
    } else if (hasWish) {
      const speed = Math.hypot(vx, vz);
      if (speed < MOVE.sprintSpeed) {
        // Below sprint: plain air control, same shape as the ground, so a jump
        // from a standstill still steers toward the input.
        const [nx, nz] = accelerate(vx, vz, wishX, wishZ, MOVE.sprintSpeed, MOVE.airAccel, dt);
        vx = nx;
        vz = nz;
      } else {
        // At or above sprint: only the clamped along-wish budget may touch the
        // velocity. Keeping the input off-axis is worth a perpendicular sliver,
        // which lengthens the vector as it turns — a real speed source, but one
        // that needs a continuous mouse turn to stay off-axis.
        const along = vx * wishX + vz * wishZ;
        const budget = MOVE.airWishBudget - along;
        if (budget > 0) {
          const gain = Math.min(budget, MOVE.airStrafeAccel * dt);
          vx += wishX * gain;
          vz += wishZ * gain;
        }
      }
      vy -= MOVE.gravity * dt;
    } else {
      vy -= MOVE.gravity * dt;
    }

    // Wall run attach: slide along the surface, then boost. Attaching must never
    // cost speed 閳?the into-wall component is redirected, not deleted.
    // Corner/end faces report diagonal normals and are never attach surfaces
    // — except on curved walls, whose normals are legitimately diagonal.
    const wallCurved = context.wall?.curved === true;
    const wallIdentity = context.wall?.id;
    const sameWallLocked =
      !wallCurved &&
      wallLockTime > 0 &&
      wallLockId !== '' &&
      wallIdentity !== undefined &&
      wallIdentity === wallLockId;
    if (
      !wallRun &&
      context.wall !== null &&
      !sameWallLocked &&
      wallCooldown <= 0 &&
      jumps <= 2 &&
      (wallCurved ||
        Math.abs(context.wall.nx) > 0.92 ||
        Math.abs(context.wall.nz) > 0.92)
    ) {
      const speed = Math.hypot(vx, vz);
      const nx = context.wall.nx;
      const nz = context.wall.nz;
      // Input clearly pulling off the surface is a departure, not a run.
      const pushingOff = hasWish && wishX * nx + wishZ * nz > MOVE.wallPushOffTolerance;
      if (speed > MOVE.wallMinSpeed && vy > -6 && !pushingOff) {
        // TTF2 chain rule, applied unconditionally at attach: the whole
        // horizontal velocity rotates onto the wall tangent, magnitude kept.
        // The wall never eats speed — a kick off one wall carries its full
        // speed onto a perpendicular wall. Rotation direction follows the
        // current travel; when the pilot arrives head-on (no tangent motion),
        // the look direction (then the wish) breaks the tie so a face press
        // still converts into a run instead of grinding into the wall.
        let tangentX = -nz;
        let tangentZ = nx;
        const along = vx * tangentX + vz * tangentZ;
        const travel = Math.abs(along);
        if (along < 0) {
          tangentX = -tangentX;
          tangentZ = -tangentZ;
        } else if (travel < MOVE.wallFacingTravel) {
          const pick = context.facing
            ? context.facing.x * tangentX + context.facing.z * tangentZ
            : hasWish
              ? wishX * tangentX + wishZ * tangentZ
              : 0;
          if (pick < 0) {
            tangentX = -tangentX;
            tangentZ = -tangentZ;
          }
        }
        // A run is a forward commitment, so the pilot's body has to point
        // roughly the way the run will go. Travel along the wall while facing
        // the other way is a backpedal (holding S, or backing into a wall you
        // are not looking at) — TTF2 never converts that into a wall run.
        const facingAlong = context.facing
          ? context.facing.x * tangentX + context.facing.z * tangentZ
          : 1;
        const facingAway = context.facing ? context.facing.x * nx + context.facing.z * nz : 0;
        const backpedalAlong = travel > MOVE.wallFacingTravel && facingAlong < MOVE.wallFacingDot;
        const backpedalInto = travel <= MOVE.wallFacingTravel && facingAway > MOVE.wallLookAway;
        // Same commitment rule as the mid-run drop: input that fights the
        // direction this attach would run in must not start a run — otherwise
        // holding S beside a wall would attach and peel off every cooldown.
        const wishAlong = hasWish ? wishX * tangentX + wishZ * tangentZ : 1;
        const backpedalInput = wishAlong < -MOVE.wallReverseDrop;
        if (!backpedalAlong && !backpedalInto && !backpedalInput) {
          vx = tangentX * speed;
          vz = tangentZ * speed;
          const tangentSpeed = speed;
          // The entry boost is for runs that are not already fast; applying it
          // unconditionally is what made wall-hopping compound speed.
          const boost = speed <= wallGoal ? MOVE.wallEntryBoost : 1;
          const target = Math.min(ceiling, Math.max(tangentSpeed, speed) * boost);
          const [sx, sz] = scaleTo(vx, vz, target);
          vx = sx;
          vz = sz;
          wallRun = true;
          wallTime = 0;
          wallNormalX = nx;
          wallNormalZ = nz;
          // TTF2: attach zeroes vertical velocity — the run is horizontal.
          vy = 0;
          lastWallAttach = 1;
        }
      }
    }
  } else if (!intent.jump) {
    // Constant downward bias keeps the controller snapped to slopes and steps.
    vy = -1.6;
  }

  // Single ceiling for every momentum source (wall entry, wall kick, slide hop,
  // air steering). Applied once, at the end, so no source can stack past it.
  // It stretches with speedScale so the stim can break the sober max speed.
  const finalSpeed = Math.hypot(vx, vz);
  if (finalSpeed > ceiling) {
    const [cx, cz] = scaleTo(vx, vz, ceiling);
    vx = cx;
    vz = cz;
  }

  return {
    vx,
    vy: Number.isFinite(vy) ? vy : 0,
    vz,
    jumps,
    sliding,
    slideTime: sliding ? slideTime : 0,
    slideDirX,
    slideDirZ,
    wallRun,
    wallTime,
    wallCooldown,
    wallNormalX,
    wallNormalZ,
    // Airborne clears the window: momentum is carried by the velocity itself.
    landTimer: grounded ? landTimer : 0,
    lastWallKick,
    lastWallAttach,
    wallLockTime,
    wallLockId,
    // Only meaningful while the run lives: a fresh attach starts the dwell at 0.
    wallLookTime: wallRun ? wallLookTime : 0,
  };
}

/** True when a landing this step should reset the animation/tilt state. */
export function justLanded(previousGrounded: boolean, grounded: boolean): boolean {
  return !previousGrounded && grounded;
}
