/**
 * Weapon recoil, modelled on Titanfall 2's C.A.R. rather than on CS.
 *
 * The reference analysis (BV1Kf4y1H7rK) splits shooting into three axes:
 *
 *   1. RECOIL - the muzzle climbs along a path. CS:GO fixes that path so you
 *      can memorise it; R6/VALORANT randomise it so you cannot. Titanfall 2
 *      does neither: the CAR's kick is small, mostly vertical, with a visible
 *      bump on the first few rounds and a faint left/right jitter after. There
 *      is nothing to memorise and nothing to fight - TF2 players train tracking,
 *      not spray patterns.
 *
 *   2. BLOOM (bloomOffset) - a random cone that grows per shot and shrinks once
 *      you stop. The CAR is famous for the opposite ("its crosshairs barely
 *      bloom"), so the cone here is small: 0.6 deg at full spray.
 *
 *   3. CROSSHAIR - the HUD draws the cone as an opening gap. TF2 shows the same
 *      thing, and its Counterweight mod exists purely to freeze that gap.
 *
 * Bullets always follow the crosshair (the Apex/CoD model, which TF2 also uses):
 * recoil costs you the target, never the bullet's line.
 *
 * Tuning target: a full 30-round magazine climbs ~2.5 deg, i.e. ~65 cm at 15 m,
 * against the 7.3 deg the CS-style pass shipped with.
 */

export interface RecoilProfile {
  readonly riseFull: number;
  readonly riseFast: number;
  readonly riseSlow: number;
  readonly riseTaper: number;
  readonly sideJitter: number;
  readonly recoverDelay: number;
  readonly recoverRate: number;
  readonly bloomPerShot: number;
  readonly bloomMax: number;
  readonly bloomRecover: number;
  readonly bloomDelay: number;
  /**
   * Time constant (seconds) for the *camera* to ease onto the logical climb.
   * 0 snaps in one frame (the old behaviour). The logic layer is untouched:
   * `up`/`side` still carry the full kick, this only decides how quickly the
   * view arrives there, so a big single-shot rise reads as a push instead of a
   * teleport.
   */
  readonly viewSmooth: number;
}

export const RECOIL: RecoilProfile = Object.freeze({
  /** Rounds that get the "noticeable" opening kick. */
  riseFull: 3,
  /** Vertical kick of those opening rounds, radians (~0.18 deg). */
  riseFast: 0.0032,
  /** Vertical kick once the ramp has settled, radians (~0.04 deg). */
  riseSlow: 0.0007,
  /** Rounds over which the kick tapers from riseFast to riseSlow. */
  riseTaper: 12,
  /** Lateral jitter of one round, radians (~0.086 deg). Random, per shot. */
  sideJitter: 0.0015,
  /** Idle time before the climb falls back, seconds. */
  recoverDelay: 0.14,
  /** Fall-back speed once the delay is over, radians per second (~20 deg/s). */
  recoverRate: 0.35,
  /** Cone added to the next shot by each round already fired, radians. */
  bloomPerShot: 0.0016,
  /** Ceiling of the cone, radians (~0.6 deg, the CAR barely blooms). */
  bloomMax: 0.0105,
  /** Cone recovery speed after the delay, radians per second (~9 deg/s). */
  bloomRecover: 0.157,
  /** Idle time before the cone starts closing, seconds. */
  bloomDelay: 0.08,
  /**
   * Barely any easing: at 0.18 deg a round the snap is not visible, and the
   * spray wants its climb to keep up with the reticle.
   */
  viewSmooth: 0.018,
});

/**
 * B3 Wingman: the opposite trade. One shot is nearly the CAR's whole magazine
 * worth of climb (~1.7 deg) but the cone stays tiny - the hand cannon is
 * pinpoint, it just points somewhere else after every round. At 156 rpm the
 * shot interval (0.38 s) is longer than `recoverDelay`, so each round starts a
 * fresh burst and the climb never compounds the way a spray does.
 */
export const WINGMAN_RECOIL: RecoilProfile = Object.freeze({
  riseFull: 1,
  /** Every round kicks the same: there is no ramp to learn on a revolver. */
  riseFast: 0.03,
  riseSlow: 0.03,
  riseTaper: 1,
  sideJitter: 0.0042,
  /**
   * Hold the raised view long enough to read it (200 ms) and let it come down
   * over ~90 ms instead of snapping back. The old 120 ms / 0.55 rad/s pair
   * finished the whole up-and-down inside 180 ms, which is what made the
   * pistol feel like a twitch rather than a kick.
   */
  recoverDelay: 0.2,
  recoverRate: 0.34,
  bloomPerShot: 0.0022,
  /** ~0.23 deg: enough to see, nowhere near enough to miss at pistol range. */
  bloomMax: 0.004,
  bloomRecover: 0.12,
  bloomDelay: 0.06,
  /**
   * 50 ms: the single-shot rise is the one place a snap is obvious, so the
   * camera takes ~3 frames to reach the top. Recovery eases out of the same
   * filter, so the fall is smooth too.
   */
  viewSmooth: 0.05,
});

/** Vertical kick of round `shot` (1-based) inside the current burst. */
export function riseAt(shot: number, profile: RecoilProfile = RECOIL): number {
  if (shot <= profile.riseFull) return profile.riseFast;
  const t = Math.min(1, (shot - profile.riseFull) / profile.riseTaper);
  return profile.riseFast + (profile.riseSlow - profile.riseFast) * t;
}

/** Total climb of a clean N-round burst, assuming no recovery between shots. */
export function climbOfBurst(rounds: number, profile: RecoilProfile = RECOIL): number {
  let total = 0;
  for (let shot = 1; shot <= rounds; shot += 1) total += riseAt(shot, profile);
  return total;
}

export interface RecoilState {
  /** Rounds fired in the current burst. 0 means "fresh, first shot pending". */
  readonly shots: number;
  /** Camera pitch offset accumulated by recoil, radians, positive = up. */
  readonly up: number;
  /** Camera yaw offset accumulated by recoil, radians, positive = right. */
  readonly side: number;
  /** Seconds since the last shot. */
  readonly idle: number;
  /** Cone half-angle the *next* shot will be fired into, radians. */
  readonly bloom: number;
}

export const RECOIL_REST: RecoilState = Object.freeze({
  shots: 0,
  up: 0,
  side: 0,
  idle: 0,
  bloom: 0,
});

/**
 * Apply one round. `lateral` is the caller's random number in [-1, 1]: the CAR
 * sways a hair, but not in a repeatable way, which is the whole difference from
 * a CS pattern. Pass 0 to fire a perfectly vertical round (tests, and the first
 * round of every burst, which is what makes taps feel so clean).
 *
 * The cone is charged for the *next* round, so callers must read `state.bloom`
 * before calling this if they want the cone this round was fired into.
 */
export function kickRecoil(
  state: RecoilState,
  lateral = 0,
  profile: RecoilProfile = RECOIL,
): RecoilState {
  const shot = state.shots + 1;
  const clamped = Math.max(-1, Math.min(1, lateral));
  return {
    shots: shot,
    up: state.up + riseAt(shot, profile),
    side: state.side + profile.sideJitter * clamped,
    idle: 0,
    bloom: Math.min(profile.bloomMax, state.bloom + profile.bloomPerShot),
  };
}

/**
 * Advance the clock. The climb holds for `recoverDelay` after the last round,
 * then falls back at `recoverRate`; the cone closes a little sooner.
 */
export function recoverRecoil(
  state: RecoilState,
  dt: number,
  profile: RecoilProfile = RECOIL,
): RecoilState {
  if (dt <= 0) return state;
  const idle = state.idle + dt;
  let up = state.up;
  let side = state.side;
  if (idle >= profile.recoverDelay) {
    const magnitude = Math.hypot(up, side);
    const fall = Math.min(1, (profile.recoverRate * dt) / Math.max(1e-6, magnitude));
    up *= 1 - fall;
    side *= 1 - fall;
  }
  const bloom =
    idle < profile.bloomDelay
      ? state.bloom
      : Math.max(0, state.bloom - profile.bloomRecover * dt);
  // Once everything is spent the burst is over: the next round restarts from
  // the opening kick instead of continuing a magazine-old ramp.
  const settled = Math.abs(up) < 1e-4 && Math.abs(side) < 1e-4 && bloom <= 0;
  if (settled && idle > profile.recoverDelay) {
    return { ...RECOIL_REST, idle };
  }
  return { shots: state.shots, up, side, idle, bloom };
}

/**
 * Ease the camera-visible climb onto the logical one.
 *
 * `recoil` is the truth (what the burst actually cost you); this is the same
 * value dragged through a first-order filter, so a shot's rise is delivered
 * over a few frames instead of one. Pure, so the feel is pinned by tests
 * rather than by eyeballing a build.
 */
export function smoothRecoilView(
  view: RecoilState,
  target: RecoilState,
  dt: number,
  profile: RecoilProfile = RECOIL,
): RecoilState {
  if (dt <= 0) return view;
  const k = profile.viewSmooth > 0 ? 1 - Math.exp(-dt / profile.viewSmooth) : 1;
  if (k >= 1) return target;
  return {
    shots: target.shots,
    up: view.up + (target.up - view.up) * k,
    side: view.side + (target.side - view.side) * k,
    idle: target.idle,
    bloom: target.bloom,
  };
}

/**
 * Uniform point inside the bloom disc, as a [yaw, pitch] offset in radians.
 * `u`/`v` are the caller's random numbers in [0, 1); passing constants makes
 * the result deterministic, which is how the tests pin the shape.
 */
export function bloomOffset(
  bloom: number,
  u: number,
  v: number,
): readonly [number, number] {
  if (bloom <= 0) return [0, 0];
  const radius = Math.sqrt(Math.min(1, Math.max(0, u))) * bloom;
  const angle = v * Math.PI * 2;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

/** The climb in degrees, for HUD readouts and probes. */
export function recoilDegrees(state: RecoilState): readonly [number, number] {
  const toDeg = 180 / Math.PI;
  return [state.up * toDeg, state.side * toDeg];
}
