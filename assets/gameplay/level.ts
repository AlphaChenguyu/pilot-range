/**
 * Whitebox PvE range, authored as plain data.
 *
 * Shape follows a Titanfall-2 style beat chain rather than a symmetric arena:
 *
 *   staging (safe) -> arena A (towers) -> wall-run trench -> arena B (three
 *   layers) -> final platform under the beacon tower
 *
 * The long axis is Z (56 m, spawn at +Z looking down -Z); X is 30 m. Every
 * height in here exists to give the movement kit a job: towers at +4 are
 * wall-run/double-jump up and sloped for the grunts, the catwalk at +3 is the
 * second firing tier, and the trench in the middle can only be crossed quickly
 * by running the wall.
 *
 * This file is the single source of truth for rendering/physics authoring
 * (`scene.pack.ts`), wall probes and hitscan, so the three never drift.
 */

export type MaterialKey =
  | 'floor'
  | 'wall'
  | 'accent'
  | 'platform'
  | 'stripe'
  | 'gun'
  | 'gun-accent'
  | 'muzzle'
  | 'impact'
  | 'reticle'
  // First-person view model: gloved hands and sleeves.
  | 'hand'
  | 'sleeve'
  // Target dummies. One palette per archetype: a pilot has to be able to name
  // the thing shooting at them from 20 m, so silhouette and colour both change
  // with `ENEMY_KITS`.
  | 'enemy-body'
  | 'enemy-head'
  | 'enemy-visor'
  | 'enemy-gun'
  | 'enemy-body-heavy'
  | 'enemy-head-heavy'
  | 'enemy-visor-heavy'
  | 'enemy-body-marksman'
  | 'enemy-head-marksman'
  | 'enemy-visor-marksman';

export interface LevelBox {
  readonly key: string;
  readonly name: string;
  /** Center of the box in world space. */
  readonly center: readonly [number, number, number];
  /** Half extents before rotation. */
  readonly half: readonly [number, number, number];
  /** Optional world rotation quaternion `[x, y, z, w]`. */
  readonly rotation?: readonly [number, number, number, number];
  readonly material: MaterialKey;
  /** Decorative only: no collider, never a walk/ray target. */
  readonly decor?: boolean;
}

const box = (
  key: string,
  name: string,
  center: readonly [number, number, number],
  half: readonly [number, number, number],
  material: MaterialKey,
  rotation?: readonly [number, number, number, number],
): LevelBox => ({ key, name, center, half, material, ...(rotation ? { rotation } : {}) });

/**
 * A solid staircase between two heights, as axis-aligned boxes.
 *
 * Stairs, not a sloped slab — and that is a bake decision, not a taste one.
 * A rotated ramp was tried first and failed twice in Recast:
 *
 *  1. a slope that merely touches a deck edge is eroded away at the seam and
 *     bakes as a separate island (`navigation-unreachable`);
 *  2. a slope that reaches *under* the deck leaves no headroom, so the last
 *     metre is not walkable at all (the bake erodes by agent height too).
 *
 * Treads of 0.3 m are inside `maxStep 0.35`, every face is axis-aligned, and
 * the steps are solid down to the lower level so there is nothing to fall
 * through. `from` is the HIGH end, `to` the LOW end; the run is walked in a
 * straight line along whichever axis the two differ on.
 */
function stairs(
  keyPrefix: string,
  namePrefix: string,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  width: number,
  material: MaterialKey = 'platform',
): LevelBox[] {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const run = Math.hypot(dx, dz);
  const rise = to[1] - from[1];
  const count = Math.max(1, Math.ceil(Math.abs(rise) / DIMS.step));
  const tread = run / count;
  const risePer = rise / count;
  const ux = run < 1e-6 ? 0 : dx / run;
  const uz = run < 1e-6 ? 0 : dz / run;
  const base = Math.min(from[1], to[1]) - 0.5;
  const half = run < 1e-6 ? [width / 2, 0, 0.1] : [Math.abs(ux) * tread / 2 + Math.abs(uz) * width / 2, 0, Math.abs(uz) * tread / 2 + Math.abs(ux) * width / 2];
  const out: LevelBox[] = [];
  for (let i = 0; i < count; i += 1) {
    const top = from[1] + risePer * (i + 1);
    const cx = from[0] + ux * tread * (i + 0.5);
    const cz = from[2] + uz * tread * (i + 0.5);
    out.push({
      key: `${keyPrefix}-${i}`,
      name: `${namePrefix} ${i + 1}`,
      center: [cx, (top + base) / 2, cz],
      half: [half[0]!, (top - base) / 2, half[2]!],
      material,
    });
  }
  return out;
}

/** Half extent in X: the range is 30 m wide. */
const ARENA_X = 15;
/** Half extent in Z: the range is 56 m deep, spawn at +Z. */
const ARENA_Z = 28;
export const ARENA_HALF_X = ARENA_X;
export const ARENA_HALF_Z = ARENA_Z;
/** Kept for callers that only care about "inside the range" on the long axis. */
export const ARENA_HALF = ARENA_Z;
/**
 * South face of the staging gate, in metres. Everything past this line is the
 * safe room: grunts can see it and walk up to the gate, but they hold fire (see
 * the AI's `SAFE_ROOM_Z` guard). One number, because the gate mesh, the pilot's
 * spawn and the AI's ceasefire all have to agree.
 */
export const STAGING_GATE_Z = 20.5;

const PERIMETER_HEIGHT = 9;
/** Beat-2 corridor walls: tall enough for a committed wall run. */
const WALL_HEIGHT = 6;

/**
 * Blockout standard — the whitebox grid every box snaps to.
 *
 * Horizontal layout lives on a 1 m grid (0.5 m subdivision for props); vertical
 * dimensions come from the character so gameplay clearances never drift:
 *
 * | Standard        | Value | Derived from                                    |
 * |-----------------|------:|-------------------------------------------------|
 * | step            | 0.3   | stair riser, below KCC autoStepMaxHeight 0.34   |
 * | cover           | 1.0   | blocks sight at chest height, vaults/jumps over |
 * | slideClear      | 1.3   | slide capsule 1.0 + margin; blocks standing 1.8 |
 * | doorClear       | 2.2   | standing capsule 1.8 + offset                   |
 * | ceilingClear    | 3.0   | standing 1.8 + jump apex ~1.1                   |
 * | slab            | 0.3   | thin platforms / bars / ledges                  |
 */
export const DIMS = Object.freeze({
  grid: 1.0,
  sub: 0.5,
  slab: 0.3,
  step: 0.3,
  cover: 1.0,
  slideClear: 1.3,
  doorClear: 2.2,
  ceilingClear: 3.0,
});

/** Player capsule (scene.pack.ts authors the matching Collider). */
export const PLAYER_RADIUS = 0.35;
export const STAND_HALF_HEIGHT = 0.55; // total 1.8 m
export const SLIDE_HALF_HEIGHT = 0.15; // total 1.0 m

export const LEVEL_BOXES: readonly LevelBox[] = Object.freeze([
  // ---- shell -------------------------------------------------------------
  // The floor is split around a 4 m trench at z = -1..1. A 8 m wide bridge
  // carries the ground route across; the trench floor 2 m below is where a
  // missed wall run drops you, and it only comes back out by double jump.
  box('floor-south', 'Floor South', [0, -0.5, 14.5], [ARENA_X, 0.5, 13.5], 'floor'),
  box('floor-north', 'Floor North', [0, -0.5, -14.5], [ARENA_X, 0.5, 13.5], 'floor'),
  box('trench-floor', 'Trench Floor', [0, -2.5, 0], [ARENA_X, 0.5, 1], 'floor'),
  box('trench-lip-south-west', 'Trench Lip South West', [-9.5, -1.5, 1], [5.5, 0.5, 0.2], 'wall'),
  box('trench-lip-south-east', 'Trench Lip South East', [9.5, -1.5, 1], [5.5, 0.5, 0.2], 'wall'),
  box('trench-lip-north-west', 'Trench Lip North West', [-9.5, -1.5, -1], [5.5, 0.5, 0.2], 'wall'),
  box('trench-lip-north-east', 'Trench Lip North East', [9.5, -1.5, -1], [5.5, 0.5, 0.2], 'wall'),
  box('bridge', 'Trench Bridge', [0, -0.5, 0], [4, 0.5, 1], 'platform'),
  box('wall-north', 'North Wall', [0, PERIMETER_HEIGHT / 2, -ARENA_Z], [ARENA_X, PERIMETER_HEIGHT / 2, 0.5], 'wall'),
  box('wall-south', 'South Wall', [0, PERIMETER_HEIGHT / 2, ARENA_Z], [ARENA_X, PERIMETER_HEIGHT / 2, 0.5], 'wall'),
  box('wall-west', 'West Wall', [-ARENA_X, PERIMETER_HEIGHT / 2, 0], [0.5, PERIMETER_HEIGHT / 2, ARENA_Z], 'wall'),
  box('wall-east', 'East Wall', [ARENA_X, PERIMETER_HEIGHT / 2, 0], [0.5, PERIMETER_HEIGHT / 2, ARENA_Z], 'wall'),

  // ---- beat 0: staging (z 20..28) ----------------------------------------
  // 1.2 m gate: the pilot vaults or double-jumps it, grunts are held out by
  // navmesh rather than by geometry, so this is a sight/flow marker, not a
  // wall. Supply crates are cover for the reload, not a camp spot.
  box('gate', 'Staging Gate', [0, 0.6, STAGING_GATE_Z - 0.5], [ARENA_X - 0.5, 0.6, 0.5], 'wall'),
  box('supply-west', 'Supply West', [-6, 0.55, 24], [1, 0.55, 1], 'platform'),
  box('supply-east', 'Supply East', [6, 0.55, 24], [1, 0.55, 1], 'platform'),

  // ---- beat 1: arena A (z 4..20) -----------------------------------------
  // Two 4 m towers: the pilot reaches them with a wall run or a double jump,
  // the grunts walk the stairs. That 6-8 s difference is the whole point of the
  // beat — take the height and you get the first shots.
  box('tower-west', 'West Tower', [-11, 2, 14], [2, 2, 2], 'platform'),
  box('tower-east', 'East Tower', [11, 2, 9], [2, 2, 2], 'platform'),
  ...stairs('stair-tower-west', 'West Tower Stair', [-11, 4, 12], [-11, 0, 5], 3),
  ...stairs('stair-tower-east', 'East Tower Stair', [11, 4, 11], [11, 0, 18], 3),
  box('low-wall', 'Entry Low Wall', [1, 0.5, 16], [5, 0.5, 0.5], 'wall'),
  // 3 m crates: chest-high cover that also breaks the two sight lines from the
  // towers down the middle. Sliding behind them is faster than walking round.
  box('crate-west', 'Crate West', [-5, 1.5, 6], [1.5, 1.5, 1.5], 'platform'),
  box('crate-east', 'Crate East', [5, 1.5, 6], [1.5, 1.5, 1.5], 'platform'),

  // ---- beat 2: trench crossing (z -1..1) ---------------------------------
  // Commit or take the bridge: the trench is 4 m of gap either side of an 8 m
  // bridge, so a wall run or a sprint jump saves the detour, and falling in
  // costs a double jump out. Grunts always take the bridge — it is the only
  // ground route, which is what keeps their approach readable.

  // ---- beat 3: arena B (z -20..-4) ---------------------------------------
  // Three firing tiers: ground, catwalk +2.5 (east, grunts can climb), centre
  // tower +4 (pilot only — no stair, that is the reward for wall-running).
  box('tower-mid', 'Centre Tower', [0, 2, -12], [4, 2, 4], 'platform'),
  box('catwalk-east', 'East Catwalk', [11.5, 2.2, -13], [2, 0.3, 5], 'platform'),
  ...stairs('stair-catwalk', 'Catwalk Stair', [11.5, 2.5, -8], [11.5, 0, -3.5], 3),
  box('pillar-west-a', 'West Pillar A', [-9, 1.5, -8], [1, 1.5, 1], 'wall'),
  box('pillar-west-b', 'West Pillar B', [-9, 1.5, -16], [1, 1.5, 1], 'wall'),

  // ---- beat 4: finale (z -28..-20) ---------------------------------------
  // The whole north end is a +1 m platform under a 12 m beacon tower. The
  // height is small on purpose: it is a stage, not a fortress — the pilot
  // jumps it, the grunts take the stair in the middle.
  box('finale-deck', 'Finale Deck', [0, 0.5, -24], [ARENA_X, 0.5, 4], 'platform'),
  ...stairs('stair-finale', 'Finale Stair', [0, 1, -20], [0, 0, -17.5], 8),
  box('beacon', 'Beacon Tower', [0, 6.5, -25], [1.5, 5.5, 1.5], 'accent'),
]);

/** Player spawn: the staging area, facing down the range (-Z). */export const PLAYER_SPAWN = Object.freeze({ x: 0, y: 0.9, z: 25.5, yaw: 0 });

/**
 * Curved (arc) walls. TTF2's same-wall re-attach lock only exists on flat
 * walls — a curved surface keeps handing you a fresh tangent, so running the
 * same curve twice in a row stays legal. Everything downstream (probe, hitscan,
 * rendering, colliders) is derived from this data so the three never drift.
 *
 * The arc lives in the XZ plane: a point at radius r and angle a sits at
 * `[cx + r*cos(a), y, cz + r*sin(a)]`, wall body spans innerR..outerR.
 */
export interface CurvedWall {
  readonly key: string;
  readonly name: string;
  /** Cylinder centre in world space (XZ). */
  readonly center: readonly [number, number];
  /** Runnable radii: the wall body fills innerR..outerR. */
  readonly innerR: number;
  readonly outerR: number;
  readonly y0: number;
  readonly y1: number;
  /** Arc span in radians, a0..a1. */
  readonly a0: number;
  readonly a1: number;
  readonly material: MaterialKey;
}

/**
 * Chord length used to tessellate a curved wall, shared by BOTH the visual mesh
 * and the collider ring so the two cannot drift apart.
 *
 * A ring of tangent planes steps its seams slightly OUTWARD from the bowl
 * centre (innerR / cos(halfStep) - innerR). At 0.8 m chords that gap is ~1 cm:
 * the same order as the character controller's 3 cm offset, so a pilot riding
 * the concave face loses and regains contact once per segment — ~12 times a
 * second at wall-run speed, which reads as judder under the camera. At 0.4 m
 * the gap is ~2.6 mm and the normal step is 1.6 degrees, comfortably inside the
 * offset, so the capsule holds one smooth contact.
 */
export const CURVE_CHORD = 0.4;

export const CURVED_WALLS: readonly CurvedWall[] = Object.freeze([
  // One arc in arena B, hugging the west side. A curved surface keeps handing
  // you a fresh tangent, so it is exempt from the same-wall re-attach lock --
  // this is the one place a pilot can chain two runs without touching ground.
  // Centre pulled 4 m off the west wall so the 3.5 m radius stays inside the
  // shell and the pilot can still get behind it.
  {
    key: 'curve-arena-b',
    name: 'Curved Wall Arena B',
    center: [-11, -12],
    innerR: 3.5,
    outerR: 4.1,
    y0: 0,
    y1: 5,
    a0: Math.PI / 2,
    a1: Math.PI * 1.5,
    material: 'accent',
  },
]);

const TAU = Math.PI * 2;

/**
 * Angle `a` folded into the arc's local range, or null when outside it.
 * Modulo-based, not an atan2 fold: a sweep longer than 180 degrees has to stay
 * unambiguous (the old fold could not tell 190 degrees from 170), and a half
 * circle sits exactly on that boundary.
 */
function arcRelative(a: number, a0: number, span: number): number | null {
  if (span >= TAU - 1e-6) return 0;
  let rel = (a - a0) % TAU;
  if (rel < 0) rel += TAU;
  return rel <= span + 1e-6 ? rel : null;
}

export const EYE_HEIGHT = 1.52;
export const STAND_HEIGHT = 1.52;
export const SLIDE_EYE_HEIGHT = 0.78;
export const GUN_EYE_HEIGHT = 1.42;

/**
 * Wall-run stripes: read which surfaces are runnable. `face` is the X side of
 * the box the stripe sits on (+1 = +X face, -1 = -X face).
 */
/**
 * Wall-run stripes: read which surfaces are runnable. `face` is the side of the
 * box the stripe sits on and `axis` the face normal: 'x' for a wall running
 * along Z, 'z' for one running along X.
 */
export const WALL_STRIPES: readonly {
  readonly key: string;
  readonly axis: 'x' | 'z';
  readonly face: 1 | -1;
  readonly y: number;
  readonly length: number;
}[] = Object.freeze([
  // Marks the two runnable faces of the centre tower — the surface the pilot
  // is meant to take when the grunts are climbing its ramp.
  { key: 'tower-mid', axis: 'x', face: 1, y: 2.6, length: 8 },
  { key: 'tower-mid', axis: 'x', face: -1, y: 2.6, length: 8 },
]);

export interface WallProbe {
  /** Outward normal of the wall, pointing away from the surface. */
  readonly nx: number;
  readonly nz: number;
  /**
   * Stable identity of the wall face (`"<box>:<face>"` or the curve key). The
   * movement state machine uses it to enforce the TTF2 flat-wall rule: within
   * a few seconds of running one flat wall you cannot run that same wall again.
   */
  readonly id: string;
  /**
   * True for curved walls. Curved surfaces are exempt from the same-wall
   * lock, and their continuously varying (often diagonal) normals must not
   * trip the box-corner rejection in the wall-run state machine.
   */
  readonly curved: boolean;
}

/**
 * Nearest vertical surface within `radius` of the capsule's horizontal center.
 * A surface must reach chest height, so a step or low cover cannot be
 * mistaken for a wall. Rotated boxes are skipped (ramps are never a wall-run
 * surface); curved walls are handled analytically instead.
 */
export function probeWall(
  position: readonly [number, number, number],
  radius = 0.48,
  minHeight = 0.55,
): WallProbe | null {
  let best: {
    distance: number;
    nx: number;
    nz: number;
    id: string;
    curved: boolean;
  } | null = null;
  for (const entry of LEVEL_BOXES) {
    if (entry.decor === true) continue;
    if (entry.rotation !== undefined) continue;
    const top = entry.center[1] + entry.half[1];
    if (top < position[1] + minHeight) continue;
    if (entry.center[1] - entry.half[1] > position[1] + 0.6) continue;
    const closestX = Math.max(
      entry.center[0] - entry.half[0],
      Math.min(position[0], entry.center[0] + entry.half[0]),
    );
    const closestZ = Math.max(
      entry.center[2] - entry.half[2],
      Math.min(position[2], entry.center[2] + entry.half[2]),
    );
    const dx = position[0] - closestX;
    const dz = position[2] - closestZ;
    const distance = Math.hypot(dx, dz);
    if (distance > radius) continue;
    if (distance < 1e-4) continue;
    if (best === null || distance < best.distance) {
      // Identity is the face, not the box: the two sides of one box are two
      // different walls as far as a run is concerned.
      const face =
        Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'px' : 'nx') : dz > 0 ? 'pz' : 'nz';
      best = {
        distance,
        nx: dx / distance,
        nz: dz / distance,
        id: `${entry.key}:${face}`,
        curved: false,
      };
    }
  }
  for (const wall of CURVED_WALLS) {
    if (wall.y1 < position[1] + minHeight) continue;
    if (wall.y0 > position[1] + 0.6) continue;
    const dx = position[0] - wall.center[0];
    const dz = position[2] - wall.center[1];
    const d = Math.hypot(dx, dz);
    if (d < 1e-4) continue;
    // Which face is the pilot next to? Inside the bowl (d < innerR) the
    // concave face points back at the centre; outside the body the convex
    // face points away from it. Inside the material itself, the nearer face.
    let gap: number;
    let sign: number;
    if (d < wall.innerR) {
      gap = wall.innerR - d;
      sign = -1;
    } else if (d > wall.outerR) {
      gap = d - wall.outerR;
      sign = 1;
    } else {
      sign = d - wall.innerR <= wall.outerR - d ? 1 : -1;
      gap = sign === 1 ? d - wall.innerR : wall.outerR - d;
    }
    if (gap > radius) continue;
    const rel = arcRelative(Math.atan2(dz, dx), wall.a0, wall.a1 - wall.a0);
    if (rel === null) continue;
    if (best === null || gap < best.distance) {
      best = {
        distance: gap,
        nx: (sign * dx) / d,
        nz: (sign * dz) / d,
        id: wall.key,
        curved: true,
      };
    }
  }
  return best === null
    ? null
    : { nx: best.nx, nz: best.nz, id: best.id, curved: best.curved };
}

export interface RayHit {
  readonly distance: number;
  readonly point: readonly [number, number, number];
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

/** Slab ray/box test. Returns the entry parameter or `null` when it misses. */
export function rayBox(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  center: readonly [number, number, number],
  half: readonly [number, number, number],
): { t: number; axis: 0 | 1 | 2; sign: 1 | -1 } | null {
  let tMin = 0;
  let tMax = Number.POSITIVE_INFINITY;
  let axis: 0 | 1 | 2 = 0;
  let sign: 1 | -1 = 1;
  for (let i = 0; i < 3; i += 1) {
    const d = direction[i] ?? 0;
    const o = origin[i] ?? 0;
    const c = center[i] ?? 0;
    const h = half[i] ?? 0;
    if (Math.abs(d) < 1e-8) {
      if (o < c - h || o > c + h) return null;
      continue;
    }
    const inv = 1 / d;
    let t1 = (c - h - o) * inv;
    let t2 = (c + h - o) * inv;
    let entrySign: 1 | -1 = -1;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
      entrySign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      axis = i as 0 | 1 | 2;
      sign = entrySign;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }
  if (tMin <= 0) return null;
  return { t: tMin, axis, sign };
}

/**
 * Nearest curved-wall surface hit by a ray: inner/outer cylinder shells plus
 * the two radial end caps. Normals point out of the wall body (inward on the
 * concave face, outward on the convex one); backfaces are rejected so a ray
 * crossing the wall always reports the first real surface.
 */
function rayCurvedWall(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  wall: CurvedWall,
): { t: number; nx: number; nz: number } | null {
  const ox = (origin[0] ?? 0) - wall.center[0];
  const oz = (origin[2] ?? 0) - wall.center[1];
  const dx = direction[0] ?? 0;
  const dz = direction[2] ?? 0;
  const span = wall.a1 - wall.a0;
  let best: { t: number; nx: number; nz: number } | null = null;
  const consider = (t: number, nx: number, nz: number) => {
    const py = (origin[1] ?? 0) + (direction[1] ?? 0) * t;
    if (py < wall.y0 || py > wall.y1) return;
    if (best === null || t < best.t) best = { t, nx, nz };
  };
  // Cylinder shells. qa==0 is a vertical ray: it can only hit the caps.
  const qa = dx * dx + dz * dz;
  if (qa > 1e-10) {
    const qb = 2 * (ox * dx + oz * dz);
    for (const [r, inward] of [
      [wall.innerR, true],
      [wall.outerR, false],
    ] as const) {
      const qc = ox * ox + oz * oz - r * r;
      const disc = qb * qb - 4 * qa * qc;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      for (const t of [(-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa)]) {
        if (t <= 1e-6) continue;
        const px = ox + dx * t;
        const pz = oz + dz * t;
        const d = Math.hypot(px, pz);
        if (Math.abs(d - r) > 1e-4) continue;
        if (arcRelative(Math.atan2(pz, px), wall.a0, span) === null) continue;
        let nx = px / d;
        let nz = pz / d;
        if (inward) {
          nx = -nx;
          nz = -nz;
        }
        // The surface must face the ray, not travel with it.
        if (nx * dx + nz * dz >= 0) continue;
        consider(t, nx, nz);
      }
    }
  }
  // End caps: radial half-planes through the cylinder centre. Outward normal
  // is +tangent at a1 and -tangent at a0 (tangent(a) = (-sin a, cos a)).
  for (const a of [wall.a0, wall.a1] as const) {
    const sign = a === wall.a1 ? 1 : -1;
    const nx = -sign * Math.sin(a);
    const nz = sign * Math.cos(a);
    const denom = dx * nx + dz * nz;
    if (denom >= -1e-9) continue;
    const t = -(ox * nx + oz * nz) / denom;
    if (t <= 1e-6) continue;
    const px = ox + dx * t;
    const pz = oz + dz * t;
    const rr = Math.hypot(px, pz);
    if (rr < wall.innerR - 1e-6 || rr > wall.outerR + 1e-6) continue;
    consider(t, nx, nz);
  }
  return best;
}

/** Nearest level surface hit by a ray. Rotated boxes fall back to their AABB. */
export function raycastLevel(
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  maxDistance = 200,
): RayHit | null {
  let hit: RayHit | null = null;
  for (const entry of LEVEL_BOXES) {
    if (entry.decor === true) continue;
    const result = rayBox(origin, direction, entry.center, entry.half);
    if (result === null || result.t > maxDistance) continue;
    if (hit !== null && result.t >= hit.distance) continue;
    const point = [
      (origin[0] ?? 0) + (direction[0] ?? 0) * result.t,
      (origin[1] ?? 0) + (direction[1] ?? 0) * result.t,
      (origin[2] ?? 0) + (direction[2] ?? 0) * result.t,
    ] as const;
    hit = {
      distance: result.t,
      point,
      nx: result.axis === 0 ? result.sign : 0,
      ny: result.axis === 1 ? result.sign : 0,
      nz: result.axis === 2 ? result.sign : 0,
    };
  }
  for (const wall of CURVED_WALLS) {
    const result = rayCurvedWall(origin, direction, wall);
    if (result === null || result.t > maxDistance) continue;
    if (hit !== null && result.t >= hit.distance) continue;
    const point = [
      (origin[0] ?? 0) + (direction[0] ?? 0) * result.t,
      (origin[1] ?? 0) + (direction[1] ?? 0) * result.t,
      (origin[2] ?? 0) + (direction[2] ?? 0) * result.t,
    ] as const;
    hit = { distance: result.t, point, nx: result.nx, ny: 0, nz: result.nz };
  }
  return hit;
}
