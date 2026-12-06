/**
 * Game-master knobs: the small set of combat numbers worth changing while the
 * game is running, plus the rules that keep them sane.
 *
 * Everything here is pure so the clamp/step behaviour is unit-tested without a
 * world, and so the HUD panel and the Engine realm agree on the same limits:
 * the HUD steps a value, this module decides whether it is legal, and the realm
 * is the only thing that owns the live copy.
 */

import { BODY_DAMAGE, ENEMY_MAX_HP, ENEMY_SHOT_DAMAGE, HEADSHOT_MULTIPLIER } from './combat.ts';

/** Channel the presentation realm sends GM commands on (the reverse direction). */
export const GM_CHANNEL = 'pilot/gm';

export interface GmState {
  /** Dummies exist and can be shot. Off hides them and clears their AI. */
  readonly enemies: boolean;
  /**
   * Dummies track, aim, fire and respawn. Off by default: the range ships as a
   * movement playground, and a dummy that shoots you while you are learning a
   * wall kick only muddies the feedback. With it off the dummies are still
   * there as standing targets — they can be shot, they just do not fight back.
   */
  readonly enemyAi: boolean;
  /** Body damage of the pilot's rifle; a head hit is this x HEADSHOT_MULTIPLIER. */
  readonly playerDamage: number;
  /** Damage one dummy round does to the pilot. 0 turns them into a light show. */
  readonly enemyDamage: number;
  /** Max health of a fresh dummy. */
  readonly enemyHp: number;
}

export interface GmLimit {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** Stepping rules for the numeric knobs. Defaults sit on the same grid. */
export const GM_LIMITS = Object.freeze({
  playerDamage: { min: 5, max: 100, step: 5 },
  enemyDamage: { min: 0, max: 40, step: 1 },
  enemyHp: { min: 10, max: 500, step: 10 },
}) satisfies Record<'playerDamage' | 'enemyDamage' | 'enemyHp', GmLimit>;

/** The shipped balance, i.e. what "reset" restores. */
export const GM_DEFAULTS: GmState = Object.freeze({
  enemies: true,
  // Movement first: the range starts quiet and the panel (F1 · 4) wakes the
  // dummies up. Reset returns here, so a session always starts unarmed.
  enemyAi: false,
  playerDamage: BODY_DAMAGE,
  enemyDamage: ENEMY_SHOT_DAMAGE,
  enemyHp: ENEMY_MAX_HP,
});

/** A head hit scales the pilot's body damage by the combat model's multiplier. */
export function headDamageFor(bodyDamage: number): number {
  return bodyDamage * HEADSHOT_MULTIPLIER;
}

/**
 * Fold a patch into the live state: numbers are snapped onto their step grid
 * and clamped to their range, so holding a "+" key can never walk the value
 * past its limit or leave it at an off-grid number.
 */
export function clampGm(patch: Partial<GmState>, current: GmState = GM_DEFAULTS): GmState {
  const snap = (value: unknown, limit: GmLimit, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    const steps = Math.round((value - limit.min) / limit.step);
    const snapped = limit.min + steps * limit.step;
    return Math.min(limit.max, Math.max(limit.min, snapped));
  };
  return {
    enemies: typeof patch.enemies === 'boolean' ? patch.enemies : current.enemies,
    enemyAi: typeof patch.enemyAi === 'boolean' ? patch.enemyAi : current.enemyAi,
    playerDamage: snap(patch.playerDamage, GM_LIMITS.playerDamage, current.playerDamage),
    enemyDamage: snap(patch.enemyDamage, GM_LIMITS.enemyDamage, current.enemyDamage),
    enemyHp: snap(patch.enemyHp, GM_LIMITS.enemyHp, current.enemyHp),
  };
}

/** One step further in `direction` (+1 / -1), snapped and clamped. */
export function stepGm(
  key: 'playerDamage' | 'enemyDamage' | 'enemyHp',
  current: GmState,
  direction: number,
): GmState {
  const limit = GM_LIMITS[key];
  const next = current[key] + Math.sign(direction) * limit.step;
  return clampGm({ [key]: next } as Partial<GmState>, current);
}
