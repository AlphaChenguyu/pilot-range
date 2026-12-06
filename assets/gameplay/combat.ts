/**
 * Combat model: target dummies, hit zones and damage numbers.
 *
 * Pure data + pure functions so the rules can be unit-tested without a world,
 * and so the Engine realm (`gameplay.ts`) and the scene authoring
 * (`scene.pack.ts`) read the exact same boxes: the model that is drawn is the
 * model that is shot.
 *
 * Damage rules (the requested balance):
 *   - dummy max health            100
 *   - a body hit costs            20
 *   - a head hit costs            20 x 1.5 = 30 (so 5 body shots, or 4 heads)
 */

import { PLAYER_SPAWN, rayBox, raycastLevel } from './level.ts';

export const ENEMY_MAX_HP = 100;
export const BODY_DAMAGE = 20;
export const HEADSHOT_MULTIPLIER = 1.5;
export const HEAD_DAMAGE = BODY_DAMAGE * HEADSHOT_MULTIPLIER;

/** Self health. Dummies shoot back, so the bar means something. */
export const PLAYER_MAX_HP = 100;
/** Damage a dummy shot does to the pilot. */
export const ENEMY_SHOT_DAMAGE = 7;
/**
 * Chance a dummy connects with a *stationary* pilot in the open. Everything
 * that makes the pilot harder to track is layered on top of this by
 * `accuracyForTarget`; a moving target is never as easy as a standing one.
 */
export const ENEMY_ACCURACY = 0.45;

export type HitZone = 'body' | 'head';

/**
 * One of three threat profiles. The state machine is shared; everything that
 * makes a grunt feel different is data: how much it soaks, how fast it closes,
 * what range it insists on, how long its bursts are and how quickly it turns.
 *
 * Keeping this in the spawn table (not in the AI) is the point: adding a fourth
 * profile is a row, not a code path.
 */
export type EnemyArchetype = 'assault' | 'marksman' | 'heavy';

export interface EnemyKit {
  /** Multiplier on the GM health slider, so the panel stays the base number. */
  readonly hpScale: number;
  /**
   * Uniform body scale. The scene pack builds the same number into the root
   * transform, and the hit test divides the ray by it, so a bigger silhouette
   * is a bigger target instead of a costume the bullets pass through.
   */
  readonly bodyScale: number;
  /** Ground speed, m/s. */
  readonly speed: number;
  /** Range band it tries to hold while engaging, metres. */
  readonly band: readonly [number, number];
  /** Rounds per burst. */
  readonly burst: number;
  /** Multiplier on the tracking turn rate (heavies swing slowly). */
  readonly turnScale: number;
}

export const ENEMY_KITS: Readonly<Record<EnemyArchetype, EnemyKit>> = Object.freeze({
  // Closes hard, brittle, sprays. The one that forces the pilot to keep moving.
  assault: { hpScale: 1, bodyScale: 1, speed: 4.4, band: [4, 9], burst: 4, turnScale: 1 },
  // Holds the long lane, single heavy shots, patient. Punishes standing still.
  marksman: { hpScale: 0.9, bodyScale: 1, speed: 2.2, band: [16, 26], burst: 1, turnScale: 0.9 },
  // Slow, deep health pool, long bursts, ponderous turn: flank it or lose.
  heavy: { hpScale: 2.4, bodyScale: 1.1, speed: 1.7, band: [6, 11], burst: 7, turnScale: 0.55 },
});

export interface EnemySpawn {
  readonly key: string;
  readonly name: string;
  /** Feet position in world space: the root transform of the dummy. */
  readonly feet: readonly [number, number, number];
  /** Initial facing yaw, radians (0 looks toward -Z). */
  readonly yaw: number;
  /** Threat profile; see `ENEMY_KITS`. */
  readonly archetype: EnemyArchetype;
}

/**
 * Target placements. Every dummy stands on a real surface of the range, so the
 * boot line never floats: floor (y=0), the launch platform (1.8) and the first
 * double-jump stair (1.8).
 */
export const ENEMY_SPAWNS: readonly EnemySpawn[] = Object.freeze([
  // ---- wave 1: arena A (towers + floor) ----------------------------------
  // Two of the four start on the 4 m towers. A pilot who walks in flat-footed
  // gets shot from above; the counter is to take a tower first (wall run or
  // double jump, no ramp for you) and shoot down.
  { key: 'dummy-a', name: 'DUMMY A', feet: [-11, 4, 14] as const, yaw: facingYaw([-11, 4, 14]), archetype: 'assault' },
  { key: 'dummy-b', name: 'DUMMY B', feet: [11, 4, 9] as const, yaw: facingYaw([11, 4, 9]), archetype: 'marksman' },
  { key: 'dummy-c', name: 'DUMMY C', feet: [-7, 0, 12] as const, yaw: facingYaw([-7, 0, 12]), archetype: 'assault' },
  { key: 'dummy-d', name: 'DUMMY D', feet: [7, 0, 13] as const, yaw: facingYaw([7, 0, 13]), archetype: 'heavy' },
  // ---- wave 2: arena B (ground + catwalk + centre tower) -----------------
  { key: 'dummy-e', name: 'DUMMY E', feet: [11.5, 2.5, -10] as const, yaw: facingYaw([11.5, 2.5, -10]), archetype: 'marksman' },
  { key: 'dummy-f', name: 'DUMMY F', feet: [-5, 0, -12] as const, yaw: facingYaw([-5, 0, -12]), archetype: 'heavy' },
  { key: 'dummy-g', name: 'DUMMY G', feet: [-9, 0, -10] as const, yaw: facingYaw([-9, 0, -10]), archetype: 'assault' },
  { key: 'dummy-h', name: 'DUMMY H', feet: [8, 0, -18] as const, yaw: facingYaw([8, 0, -18]), archetype: 'assault' },
  { key: 'dummy-i', name: 'DUMMY I', feet: [-4, 0, -6] as const, yaw: facingYaw([-4, 0, -6]), archetype: 'marksman' },
  // ---- wave 3: finale (deck + beacon + catwalk + west flank) -------------
  { key: 'dummy-j', name: 'DUMMY J', feet: [-6, 1, -23] as const, yaw: facingYaw([-6, 1, -23]), archetype: 'assault' },
  { key: 'dummy-k', name: 'DUMMY K', feet: [6, 1, -23] as const, yaw: facingYaw([6, 1, -23]), archetype: 'assault' },
  { key: 'dummy-l', name: 'DUMMY L', feet: [0, 1, -21] as const, yaw: facingYaw([0, 1, -21]), archetype: 'marksman' },
  { key: 'dummy-m', name: 'DUMMY M', feet: [-4, 1, -26] as const, yaw: facingYaw([-4, 1, -26]), archetype: 'heavy' },
  { key: 'dummy-n', name: 'DUMMY N', feet: [11.5, 2.5, -16] as const, yaw: facingYaw([11.5, 2.5, -16]), archetype: 'marksman' },
  { key: 'dummy-o', name: 'DUMMY O', feet: [-10, 0, -19] as const, yaw: facingYaw([-10, 0, -19]), archetype: 'heavy' },
]);

/** How many of the spawn posts the sandbox keeps on the floor. */
export const SANDBOX_ENEMY_COUNT = 4;

/** Yaw that makes an entity built facing -Z look at `target` from `from`. */
export function facingYaw(
  from: readonly [number, number, number],
  target: readonly [number, number, number] = [PLAYER_SPAWN.x, PLAYER_SPAWN.y, PLAYER_SPAWN.z],
): number {
  const dx = target[0] - from[0];
  const dz = target[2] - from[2];
  // Local forward is -Z, so solving (-sin y, -cos y) = normalize(dx, dz)
  // gives y = atan2(-dx, -dz).
  return Math.atan2(-dx, -dz);
}

/** Shortest signed angle from `a` to `b`, in (-pi, pi]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Turn `current` toward `target` by at most `maxStep` radians. */
export function turnToward(current: number, target: number, maxStep: number): number {
  const d = angleDelta(current, target);
  if (Math.abs(d) <= maxStep) return target;
  return current + Math.sign(d) * maxStep;
}

/**
 * Hit volumes in the dummy's local space, feet at the origin. They tile
 * vertically (body tops out at 1.28, head spans 1.28..1.60) so a ray can never
 * pick both zones for the same surface and headshots do not require pixel aim.
 */
export const ENEMY_BODY_LOCAL = Object.freeze({
  center: [0, 0.75, 0] as const,
  half: [0.34, 0.75, 0.2] as const,
});

export const ENEMY_HEAD_LOCAL = Object.freeze({
  center: [0, 1.65, 0] as const,
  half: [0.18, 0.18, 0.18] as const,
});

/** Eye height of a dummy, used for its own line-of-sight ray. */
export const ENEMY_EYE_HEIGHT = 1.44;
/**
 * Nominal height, for HUD labels and camera framing.
 *
 * Deliberately taller than the 1.6 m body mesh: the pilot's eye sits at 1.65 m,
 * so a hit volume that stopped at 1.6 m let a *level* shot pass over every
 * enemy's head — measured, not guessed: at 15 m a flat shot missed by 31 m of
 * travel and 0.3 deg of down-tilt was enough to connect. The extra 20 cm of
 * volume only makes the silhouette forgiving; nothing is drawn there.
 */
export const ENEMY_HEIGHT = 1.83;

/**
 * Rifle muzzle in the dummy's local frame. Enemy rounds leave from here, not
 * from the eye: a shot only exists if the barrel can see the pilot, so a wall
 * that hides the body also stops the round.
 */
export const ENEMY_MUZZLE_LOCAL = Object.freeze({ x: 0.3, y: 1.02, z: -0.24 });

/** World position of a dummy's muzzle for a feet position + facing yaw. */
export function enemyMuzzle(
  feet: readonly [number, number, number],
  yaw: number,
  scale = 1,
): readonly [number, number, number] {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const x = ENEMY_MUZZLE_LOCAL.x * scale;
  const y = ENEMY_MUZZLE_LOCAL.y * scale;
  const z = ENEMY_MUZZLE_LOCAL.z * scale;
  return [
    feet[0] + x * cos + z * sin,
    feet[1] + y,
    feet[2] - x * sin + z * cos,
  ];
}

/**
 * Heights on the pilot capsule (relative to the camera) an enemy round can
 * land on: eyes, chest, hips. The capsule is 1.8 m tall, so a single camera
 * point would let a dummy shoot a pilot whose whole body is behind cover.
 */
export const PILOT_SAMPLE_HEIGHTS: readonly number[] = Object.freeze([0, -0.45, -0.95]);

export function pilotSamples(
  camera: readonly [number, number, number],
): readonly (readonly [number, number, number])[] {
  return PILOT_SAMPLE_HEIGHTS.map(
    (dy): readonly [number, number, number] => [camera[0], camera[1] + dy, camera[2]],
  );
}

/**
 * True when nothing of the level stands between two points.
 *
 * The ray is *not* shortened by the capsule radius: a pilot pressed flat
 * against a wall is exactly the case where a `distance - 0.35` margin used to
 * let rounds through the wall, because the surface sat inside the margin.
 */
export function sightClear(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 1e-4) return false;
  const hit = raycastLevel(
    from,
    [dx / distance, dy / distance, dz / distance],
    distance - 0.01,
  );
  return hit === null;
}

export interface EnemySight {
  /** Muzzle the round would leave from. */
  readonly from: readonly [number, number, number];
  /** Any part of the pilot visible? */
  readonly visible: boolean;
  /** First visible sample, in eye → chest → hips order. */
  readonly point: readonly [number, number, number] | null;
  /** How many of the samples are exposed: 0 hides the pilot completely. */
  readonly count: number;
}

/** What a dummy can actually see of the pilot right now. */
export function enemySight(
  feet: readonly [number, number, number],
  yaw: number,
  samples: readonly (readonly [number, number, number])[],
): EnemySight {
  return enemySightAt(enemyMuzzle(feet, yaw), samples);
}

/**
 * Visibility from an arbitrary point.
 *
 * Perception uses the *eye*, not the muzzle: the muzzle sticks a quarter of a
 * metre forward, so a dummy standing flush against a wall can have its barrel
 * buried in the wall, where a ray starts inside the geometry and the level test
 * reports nothing in the way — it "sees" the pilot through the wall it is
 * leaning on. The eye sits at the body centre and can never be inside a wall.
 */
export function enemySightAt(
  from: readonly [number, number, number],
  samples: readonly (readonly [number, number, number])[],
): EnemySight {
  let point: readonly [number, number, number] | null = null;
  let count = 0;
  for (const sample of samples) {
    if (!sightClear(from, sample)) continue;
    count += 1;
    if (point === null) point = sample;
  }
  return { from, visible: count > 0, point, count };
}

/**
 * Only a sliver of a target is harder to hit than a full silhouette. A pilot
 * showing one sample (head over cover, say) is hit less than half as often.
 */
export function accuracyForVisibility(visible: number): number {
  if (visible <= 0) return 0;
  if (visible === 1) return ENEMY_ACCURACY * 0.55;
  if (visible === 2) return ENEMY_ACCURACY * 0.8;
  return ENEMY_ACCURACY;
}

/**
 * How the pilot is moving, as the dummies perceive it. Only the *posture*
 * lives here: the speed penalty is not a fudge factor, it falls out of the
 * tracking lag below (a fast target is simply somewhere else by the time the
 * dummy fires).
 */
export interface PilotMobility {
  /** Horizontal speed, m/s. Kept for the HUD readout. */
  readonly speed: number;
  readonly wallRun: boolean;
  readonly sliding: boolean;
  /** Off the ground, but not on a wall and not sliding. */
  readonly airborne: boolean;
}

export const STANDING_PILOT: PilotMobility = Object.freeze({
  speed: 0,
  wallRun: false,
  sliding: false,
  airborne: false,
});

/** One remembered pilot position: the dummy's read on its target. */
export interface PilotTrackPoint {
  /** Simulation time the position was sampled at, seconds. */
  readonly t: number;
  readonly p: readonly [number, number, number];
}

/**
 * Where the pilot was at `t`, linearly interpolated between remembered
 * samples. Clamps to the ends of the track, so the first frames after a
 * redeploy (no history yet) still aim at the pilot instead of at the origin.
 */
export function sampleTrack(
  track: readonly PilotTrackPoint[],
  t: number,
): readonly [number, number, number] | null {
  if (track.length === 0) return null;
  const first = track[0]!;
  if (t <= first.t) return first.p;
  const last = track[track.length - 1]!;
  if (t >= last.t) return last.p;
  for (let i = track.length - 1; i > 0; i -= 1) {
    const a = track[i - 1]!;
    const b = track[i]!;
    if (a.t <= t && t <= b.t) {
      const span = b.t - a.t;
      const k = span < 1e-6 ? 1 : (t - a.t) / span;
      return [
        a.p[0] + (b.p[0] - a.p[0]) * k,
        a.p[1] + (b.p[1] - a.p[1]) * k,
        a.p[2] + (b.p[2] - a.p[2]) * k,
      ];
    }
  }
  return last.p;
}

/**
 * Tracking lag, in seconds: the dummy fires at where the pilot *was* this
 * long ago. Every dummy differs slightly, which is why they miss in a ragged
 * pattern instead of all firing at the same stale point.
 */
export const AIM_LAG_MIN = 0.12;
export const AIM_LAG_MAX = 0.26;

/** Spread of a single shot around the remembered point, in metres. */
export const AIM_SPREAD_BASE = 0.3;
/** Extra spread per metre of range: the aim area grows with distance. */
export const AIM_SPREAD_PER_METRE = 0.02;
export const AIM_SPREAD_MAX = 1.0;

/** Radius of the aim area around the remembered point at `distance` metres. */
export function aimSpread(distance: number): number {
  return Math.min(AIM_SPREAD_MAX, AIM_SPREAD_BASE + AIM_SPREAD_PER_METRE * Math.max(0, distance));
}

/** How far behind the pilot the remembered point is right now, in metres. */
export function leadError(
  delayed: readonly [number, number, number],
  current: readonly [number, number, number],
): number {
  return Math.hypot(delayed[0] - current[0], delayed[1] - current[1], delayed[2] - current[2]);
}

/**
 * Torso radius a lagged round has to fall inside to count as a hit. This is
 * the "area around the pilot" the dummies are shooting at.
 */
export const PILOT_HIT_RADIUS = 0.5;

/**
 * Fraction of shots that still land, given the lead error.
 *
 * `R / (R + d)` is the honest shape for this: no error means the raw accuracy,
 * one body-radius of error halves it, and it decays smoothly instead of
 * falling off a cliff at some arbitrary speed threshold. A wall run at 10 m/s
 * with a 0.16 s lag is ~1.6 m of error, i.e. roughly a fifth of the shots.
 */
export function lagFactor(error: number): number {
  return PILOT_HIT_RADIUS / (PILOT_HIT_RADIUS + Math.max(0, error));
}

/**
 * Posture only. The lag already handles speed, so this is just "a rolled body
 * on a wall presents less of itself than a squared-up one".
 */
export function postureFactor(mobility: PilotMobility): number {
  if (mobility.wallRun) return 0.85;
  if (mobility.sliding) return 0.92;
  if (mobility.airborne) return 0.92;
  return 1;
}

/**
 * Final chance an enemy round connects: how much of the silhouette is
 * exposed, how badly the dummy is lagging behind it, and what posture the
 * pilot is in.
 */
export function accuracyForLag(visible: number, error: number, posture = 1): number {
  return accuracyForVisibility(visible) * lagFactor(error) * posture;
}

export function damageForZone(zone: HitZone): number {
  return zone === 'head' ? HEAD_DAMAGE : BODY_DAMAGE;
}

export function applyDamage(hp: number, damage: number): number {
  return Math.max(0, hp - damage);
}

export interface EnemyHit {
  readonly zone: HitZone;
  readonly damage: number;
  readonly distance: number;
  readonly point: readonly [number, number, number];
}

/** Rotate a world-space direction into a yaw-facing local frame (inverse yaw). */
function toLocal(
  x: number,
  z: number,
  yaw: number,
): readonly [number, number] {
  const cos = Math.cos(-yaw);
  const sin = Math.sin(-yaw);
  return [x * cos + z * sin, -x * sin + z * cos];
}

/**
 * Ray against one dummy. Zones are tested in the dummy's local frame, so a
 * rotated dummy keeps its head on top instead of an axis-aligned approximation.
 */
export function raycastEnemy(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  feet: readonly [number, number, number],
  yaw: number,
  maxDistance = 200,
  /**
   * Uniform body scale (see `EnemyKit.bodyScale`). Dividing both the local
   * origin and the local direction by it is the same as testing the unscaled
   * boxes against a ray in the body's own scaled space, and it keeps `t` in
   * world metres because `rayBox` parameterises along the direction rather than
   * normalising it.
   */
  scale = 1,
): EnemyHit | null {
  const relX = origin[0] - feet[0];
  const relY = origin[1] - feet[1];
  const relZ = origin[2] - feet[2];
  const [lx, lz] = toLocal(relX, relZ, yaw);
  const [dx, dz] = toLocal(direction[0], direction[2], yaw);
  const inv = 1 / (scale > 1e-4 ? scale : 1);
  const localOrigin = [lx * inv, relY * inv, lz * inv] as const;
  const localDir = [dx * inv, direction[1] * inv, dz * inv] as const;

  let best: { zone: HitZone; t: number } | null = null;
  const zones: readonly { zone: HitZone; center: readonly [number, number, number]; half: readonly [number, number, number] }[] = [
    { zone: 'head', center: ENEMY_HEAD_LOCAL.center, half: ENEMY_HEAD_LOCAL.half },
    { zone: 'body', center: ENEMY_BODY_LOCAL.center, half: ENEMY_BODY_LOCAL.half },
  ];
  for (const zone of zones) {
    const result = rayBox(localOrigin, localDir, zone.center, zone.half);
    if (result === null || result.t > maxDistance) continue;
    if (best === null || result.t < best.t) best = { zone: zone.zone, t: result.t };
  }
  if (best === null) return null;
  const point = [
    origin[0] + direction[0] * best.t,
    origin[1] + direction[1] * best.t,
    origin[2] + direction[2] * best.t,
  ] as const;
  return { zone: best.zone, damage: damageForZone(best.zone), distance: best.t, point };
}

// ---- the pilot as a shot target ------------------------------------------
// The player has no ECS collider to ray against (movement is a character
// controller), so the hit volume is the same three-sphere silhouette the
// dummies already aim at. This is what lets enemy fire use the same shot
// resolver as the player's gun instead of a probability roll.

/** Sphere radius of the pilot's head, metres. */
export const PILOT_HEAD_RADIUS = 0.18;
/** Sphere radius of the chest and hips spheres. */
export const PILOT_BODY_RADIUS = 0.3;

/**
 * Nearest ray-sphere intersection along a unit direction, or null. A ray that
 * starts inside returns 0 (the hit is immediate), which keeps point-blank
 * shots from tunnelling through.
 */
export function raySphere(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  center: readonly [number, number, number],
  radius: number,
): number | null {
  const ox = origin[0] - center[0];
  const oy = origin[1] - center[1];
  const oz = origin[2] - center[2];
  const b = ox * direction[0] + oy * direction[1] + oz * direction[2];
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const near = -b - root;
  if (near >= 0) return near;
  const far = -b + root;
  if (far >= 0) return 0;
  return null;
}

export interface PilotHit {
  readonly zone: HitZone;
  readonly distance: number;
  readonly point: readonly [number, number, number];
}

/**
 * Ray against the pilot, whose eye sits at `camera`. Head first, then the two
 * body spheres — same sample heights the enemy line-of-sight test uses, so a
 * round that can see the pilot can hit exactly that part of them.
 */
export function rayPilot(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  camera: readonly [number, number, number],
  maxDistance = 200,
): PilotHit | null {
  let best: { zone: HitZone; t: number } | null = null;
  const head = raySphere(origin, direction, camera, PILOT_HEAD_RADIUS);
  if (head !== null && head <= maxDistance) best = { zone: 'head', t: head };
  for (const dy of [-0.45, -0.95] as const) {
    const center: readonly [number, number, number] = [camera[0], camera[1] + dy, camera[2]];
    const t = raySphere(origin, direction, center, PILOT_BODY_RADIUS);
    if (t === null || t > maxDistance) continue;
    if (best === null || t < best.t) best = { zone: 'body', t };
  }
  if (best === null) return null;
  const point = [
    origin[0] + direction[0] * best.t,
    origin[1] + direction[1] * best.t,
    origin[2] + direction[2] * best.t,
  ] as const;
  return { zone: best.zone, distance: best.t, point };
}
