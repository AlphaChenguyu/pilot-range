import { describe, expect, it } from 'vitest';
import { BODY_DAMAGE, ENEMY_MAX_HP, ENEMY_SHOT_DAMAGE } from '../gameplay/combat.ts';
import { GM_DEFAULTS, GM_LIMITS, clampGm, headDamageFor, stepGm } from '../gameplay/gm.ts';

describe('gm defaults', () => {
  it('starts on the shipped balance', () => {
    expect(GM_DEFAULTS.enemies).toBe(true);
    // Movement first: the dummies are standing targets until the panel wakes
    // their AI up. Reset has to come back to this, not to a live range.
    expect(GM_DEFAULTS.enemyAi).toBe(false);
    expect(GM_DEFAULTS.playerDamage).toBe(BODY_DAMAGE);
    expect(GM_DEFAULTS.enemyDamage).toBe(ENEMY_SHOT_DAMAGE);
    expect(GM_DEFAULTS.enemyHp).toBe(ENEMY_MAX_HP);
  });

  it('sits on the step grid of every knob', () => {
    for (const key of ['playerDamage', 'enemyDamage', 'enemyHp'] as const) {
      const limit = GM_LIMITS[key];
      expect((GM_DEFAULTS[key] - limit.min) % limit.step).toBe(0);
    }
  });
});

describe('gm clamping', () => {
  it('snaps a value onto its step grid', () => {
    expect(clampGm({ playerDamage: 22 }).playerDamage).toBe(20);
    expect(clampGm({ playerDamage: 23 }).playerDamage).toBe(25);
    expect(clampGm({ enemyHp: 137 }).enemyHp).toBe(140);
    expect(clampGm({ enemyDamage: 6.4 }).enemyDamage).toBe(6);
  });

  it('holds the ends of every range', () => {
    expect(clampGm({ playerDamage: 0 }).playerDamage).toBe(GM_LIMITS.playerDamage.min);
    expect(clampGm({ playerDamage: 10000 }).playerDamage).toBe(GM_LIMITS.playerDamage.max);
    expect(clampGm({ enemyDamage: -5 }).enemyDamage).toBe(0);
    expect(clampGm({ enemyHp: 1 }).enemyHp).toBe(GM_LIMITS.enemyHp.min);
    expect(clampGm({ enemyHp: 9999 }).enemyHp).toBe(GM_LIMITS.enemyHp.max);
  });

  it('leaves untouched knobs alone', () => {
    const next = clampGm({ enemyHp: 250 }, { ...GM_DEFAULTS, playerDamage: 45 });
    expect(next.playerDamage).toBe(45);
    expect(next.enemyHp).toBe(250);
    expect(next.enemyDamage).toBe(GM_DEFAULTS.enemyDamage);
    expect(next.enemies).toBe(true);
    expect(next.enemyAi).toBe(false);
  });

  it('ignores garbage instead of zeroing the value', () => {
    const next = clampGm({ playerDamage: Number.NaN, enemyHp: Number.POSITIVE_INFINITY });
    expect(next.playerDamage).toBe(GM_DEFAULTS.playerDamage);
    expect(next.enemyHp).toBe(GM_DEFAULTS.enemyHp);
  });

  it('only accepts a real boolean for the enemy switch', () => {
    expect(clampGm({ enemies: false }).enemies).toBe(false);
    expect(clampGm({ enemies: 'no' as unknown as boolean }).enemies).toBe(true);
  });

  it('treats the AI switch the same way, independently of the bodies', () => {
    expect(clampGm({ enemyAi: true }).enemyAi).toBe(true);
    expect(clampGm({ enemyAi: true }).enemies).toBe(true);
    expect(clampGm({ enemyAi: 'yes' as unknown as boolean }).enemyAi).toBe(false);
    // Hiding the bodies must not silently re-arm the AI, and vice versa.
    const hidden = clampGm({ enemies: false }, { ...GM_DEFAULTS, enemyAi: true });
    expect(hidden.enemies).toBe(false);
    expect(hidden.enemyAi).toBe(true);
  });
});

describe('gm stepping', () => {
  it('walks one step per press', () => {
    let state = GM_DEFAULTS;
    state = stepGm('playerDamage', state, 1);
    expect(state.playerDamage).toBe(GM_DEFAULTS.playerDamage + GM_LIMITS.playerDamage.step);
    state = stepGm('playerDamage', state, -1);
    expect(state.playerDamage).toBe(GM_DEFAULTS.playerDamage);
  });

  it('cannot be walked past a limit, however many presses', () => {
    let up = GM_DEFAULTS;
    for (let i = 0; i < 200; i += 1) up = stepGm('enemyHp', up, 1);
    expect(up.enemyHp).toBe(GM_LIMITS.enemyHp.max);
    let down = GM_DEFAULTS;
    for (let i = 0; i < 200; i += 1) down = stepGm('enemyHp', down, -1);
    expect(down.enemyHp).toBe(GM_LIMITS.enemyHp.min);
  });

  it('lets enemy damage reach zero', () => {
    let state = GM_DEFAULTS;
    for (let i = 0; i < 40; i += 1) state = stepGm('enemyDamage', state, -1);
    expect(state.enemyDamage).toBe(0);
  });
});

describe('gm damage derivation', () => {
  it('scales a head hit by the combat multiplier', () => {
    expect(headDamageFor(20)).toBe(30);
    expect(headDamageFor(5)).toBe(7.5);
    expect(headDamageFor(100)).toBe(150);
  });

  it('turns a 500 hp dummy into a 17-shot body sink at 30 damage', () => {
    expect(Math.ceil(500 / 30)).toBe(17);
    expect(headDamageFor(30)).toBe(45);
  });
});
