/**
 * The pilot's arsenal: which guns exist, what they cost you, and how switching
 * between them behaves.
 *
 * Kept pure and engine-free so the switching rules can be unit tested without a
 * world. The gameplay plugin owns the trigger, the camera and the view model;
 * this file owns only the numbers and the state machine.
 *
 * Numbers are Titanfall 2's, cross-checked against the game's own stat sheets:
 *
 *   C.A.R. SMG   846 rpm, 30 rounds, 2.1 s magazine, "barely blooms"
 *   B3 Wingman   156 rpm,  6 rounds, 2.1 s reload, 55 body / 110 head
 *
 * Damage is expressed as a scale on the GM panel's base damage (20) instead of
 * an absolute number, so the panel keeps working for both guns: 20 x 2.75 = 55.
 */
import { RECOIL, WINGMAN_RECOIL, type RecoilProfile } from './recoil.ts';

export type WeaponId = 'car' | 'wingman';

export interface WeaponSpec {
  readonly id: WeaponId;
  /** HUD name, and the label on the ammo bar. */
  readonly name: string;
  readonly magazine: number;
  /** Seconds between shots. */
  readonly fireInterval: number;
  readonly reloadTime: number;
  /** False = one round per click (the Wingman is a revolver, not a machine gun). */
  readonly automatic: boolean;
  /** Body damage = GM base damage x this. */
  readonly damageScale: number;
  /** Head damage = body damage x this. TF2: 1.5 for automatics, 2.0 for the Wingman. */
  readonly headMultiplier: number;
  readonly recoil: RecoilProfile;
  /** View-model rest pose, camera-local metres. */
  readonly rest: readonly [number, number, number];
  /** Muzzle flash size while firing, camera-local metres. */
  readonly muzzleFlash: readonly [number, number, number];
  /**
   * Scale of the view-model mesh node inside the `gun` anchor. Switching hides
   * the other weapon by writing zeroes, so the authored scale has to live
   * somewhere both the scene and the gameplay realm can read: here.
   */
  readonly viewScale: readonly [number, number, number];
  /**
   * Seconds the weapon is unavailable after a swap. TF2 lists a 0.2 s draw
   * speed; using it as a hard block is what stops swap-cancelling the Wingman's
   * reload.
   */
  readonly drawTime: number;
  /**
   * Visual tracer speed, m/s. Titanfall 2 keeps the *damage* hitscan but draws
   * every round as a fast streak that flies muzzle → impact; the speed is per
   * weapon so the CAR's small round reads nearly instant while the Wingman's
   * heavy .44 visibly travels. Never used for the hit test itself.
   */
  readonly bulletSpeed: number;
}

// Contextual typing from `WeaponSpec` is what keeps the three-component
// vectors as tuples instead of widening to number[].
const CAR: WeaponSpec = {
  id: 'car',
  name: 'CAR SMG',
  magazine: 30,
  fireInterval: 0.071,
  reloadTime: 1.55,
  automatic: true,
  damageScale: 1,
  headMultiplier: 1.5,
  recoil: RECOIL,
  rest: [0.2, -0.185, -0.41],
  // Muzzle flash card: [width, height, depth]. The crossed card's second
  // plane lives in YZ, so Z is its width — leaving it at 1 dragged a 1 m
  // streak out of the barrel. Keep it non-zero (zero makes the transform
  // singular) and equal to the card width.
  muzzleFlash: [0.055, 0.095, 0.055],
  viewScale: [0.096, 0.096, 0.096],
  drawTime: 0.2,
  // Small, fast SMG round: across the 36 m range it lands in ~0.09 s, so the
  // streak reads as a flick rather than a shot you can track.
  bulletSpeed: 380,
};

const WINGMAN: WeaponSpec = {
  id: 'wingman',
  name: 'B3 WINGMAN',
  magazine: 6,
  fireInterval: 0.385,
  reloadTime: 2.1,
  automatic: false,
  // 20 x 2.75 = 55 body, 110 head: two body shots or one headshot.
  damageScale: 2.75,
  headMultiplier: 2,
  recoil: WINGMAN_RECOIL,
  // A pistol sits closer and higher than the rifle: the barrel points at the
  // crosshair instead of converging from the hip. The anchor is the middle of
  // the modelled gun, so the rest Z also has to keep the *grip* end from
  // crossing the near plane — at -0.33 the rear of the frame sat 20 cm from the
  // eye and a third of the screen was pistol.
  //
  // Matched to the Titanfall 2 reference frame: the muzzle lands just below and
  // slightly right of the reticle (~0.53, 0.55 in screen space) and the grip is
  // cropped by the bottom edge, so the hand cannon reads as held rather than
  // floating. The first pass sat at (0.60, 0.49) with the whole grip in frame.
  rest: [0.16, -0.29, -0.6],
  // A hand cannon's flash is wider but shorter-lived-looking than the rifle's.
  muzzleFlash: [0.045, 0.08, 0.045],
  // The imported Wingman mesh is authored in millimetres (189.9 long on X), so
  // the node scale is small and uniform: 189.9 * 0.0042 * the rig's own 0.5 puts
  // the hand cannon at ~0.40 m, visibly shorter than the rifle's 0.50 m.
  viewScale: [0.0042, 0.0042, 0.0042],
  drawTime: 0.2,
  // A slow heavy revolver round: the streak is visibly in flight, which is
  // what makes the Wingman feel like a hand cannon instead of a hitscan laser.
  bulletSpeed: 240,
};

export const WEAPONS: Readonly<Record<WeaponId, WeaponSpec>> = { car: CAR, wingman: WINGMAN };

/** Swap order. Two slots today; the table is the only place that says so. */
export const WEAPON_ORDER: readonly WeaponId[] = Object.freeze(['car', 'wingman'] as const);

export function isWeaponId(value: unknown): value is WeaponId {
  return value === 'car' || value === 'wingman';
}

/**
 * The slot a wheel notch lands on. `direction` follows the W3C wheel sign
 * (`+1` = scroll down/away, `-1` = scroll up/toward), so one convention serves
 * the mouse wheel and any future gamepad bumper. Wraps in both directions, so a
 * future 3rd slot costs nothing here.
 */
export function cycleWeapon(current: WeaponId, direction: number): WeaponId {
  const count = WEAPON_ORDER.length;
  const index = WEAPON_ORDER.indexOf(current);
  if (index < 0) return WEAPON_ORDER[0] ?? 'car';
  const step = direction >= 0 ? 1 : -1;
  return WEAPON_ORDER[(((index + step) % count) + count) % count] ?? current;
}

/** The slot the "next weapon" key lands on. */
export function nextWeapon(current: WeaponId): WeaponId {
  return cycleWeapon(current, 1);
}

/**
 * Per-weapon magazine state. Ammo is remembered across swaps: a Wingman with
 * two rounds left still has two rounds when you come back to it, which is the
 * whole point of carrying a backup.
 */
export interface Arsenal {
  readonly active: WeaponId;
  readonly ammo: Readonly<Record<WeaponId, number>>;
}

export function createArsenal(active: WeaponId = 'car'): Arsenal {
  const ammo = {} as Record<WeaponId, number>;
  for (const id of WEAPON_ORDER) ammo[id] = WEAPONS[id].magazine;
  return { active, ammo };
}

/** Swap to `to` (or the next slot). Ammo carries over untouched. */
export function switchWeapon(arsenal: Arsenal, to?: WeaponId): Arsenal {
  const target = to ?? nextWeapon(arsenal.active);
  if (target === arsenal.active) return arsenal;
  return { active: target, ammo: arsenal.ammo };
}

/** Spend one round from the active weapon. Never goes below zero. */
export function consumeRound(arsenal: Arsenal): Arsenal {
  const left = arsenal.ammo[arsenal.active];
  if (left <= 0) return arsenal;
  return { active: arsenal.active, ammo: { ...arsenal.ammo, [arsenal.active]: left - 1 } };
}

/** Refill the active weapon's magazine (a finished reload). */
export function refill(arsenal: Arsenal): Arsenal {
  return {
    active: arsenal.active,
    ammo: { ...arsenal.ammo, [arsenal.active]: WEAPONS[arsenal.active].magazine },
  };
}

export function activeSpec(arsenal: Arsenal): WeaponSpec {
  return WEAPONS[arsenal.active];
}

export function activeAmmo(arsenal: Arsenal): number {
  return arsenal.ammo[arsenal.active];
}

/**
 * Damage of one round. `base` is the GM panel's player damage: the scale keeps
 * the panel authoritative for both weapons, and the head multiplier is the
 * weapon's own (TF2 gives the Wingman 2x, every automatic 1.5x).
 */
export function roundDamage(spec: WeaponSpec, base: number, head: boolean): number {
  const body = base * spec.damageScale;
  return head ? body * spec.headMultiplier : body;
}

