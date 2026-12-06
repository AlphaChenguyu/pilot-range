import { describe, expect, it } from 'vitest';
import {
  BODY_DAMAGE,
  ENEMY_MAX_HP,
  ENEMY_SPAWNS,
  ENEMY_HEAD_LOCAL,
  HEAD_DAMAGE,
  HEADSHOT_MULTIPLIER,
  PLAYER_MAX_HP,
  angleDelta,
  applyDamage,
  damageForZone,
  enemySightAt,
  facingYaw,
  raycastEnemy,
  turnToward,
} from '../gameplay/combat.ts';
import { PLAYER_SPAWN } from '../gameplay/level.ts';

/** Where the pilot stands when a dummy spawns facing it. */
const PILOT = { x: PLAYER_SPAWN.x, z: PLAYER_SPAWN.z };

describe('damage model', () => {
  it('a body hit costs 20 and a head hit costs 30', () => {
    expect(BODY_DAMAGE).toBe(20);
    expect(HEADSHOT_MULTIPLIER).toBe(1.5);
    expect(HEAD_DAMAGE).toBeCloseTo(30, 6);
    expect(damageForZone('body')).toBe(20);
    expect(damageForZone('head')).toBeCloseTo(30, 6);
  });

  it('takes exactly 5 body hits to drop a 100 hp dummy', () => {
    let hp = ENEMY_MAX_HP;
    let shots = 0;
    while (hp > 0) {
      hp = applyDamage(hp, BODY_DAMAGE);
      shots += 1;
      expect(shots).toBeLessThan(100);
    }
    expect(shots).toBe(5);
  });

  it('takes 4 headshots to drop a 100 hp dummy', () => {
    let hp = ENEMY_MAX_HP;
    let shots = 0;
    while (hp > 0) {
      hp = applyDamage(hp, HEAD_DAMAGE);
      shots += 1;
      expect(shots).toBeLessThan(100);
    }
    expect(shots).toBe(4);
  });

  it('never goes below zero', () => {
    expect(applyDamage(3, 30)).toBe(0);
    expect(applyDamage(0, 20)).toBe(0);
  });

  it('pilot health matches the HUD cap', () => {
    expect(PLAYER_MAX_HP).toBe(100);
  });
});

describe('dummy hit volumes', () => {
  const FEET = [4, 0, -6] as const;
  const YAW = 0; // faces -Z, so a shooter south of it sees its front

  it('a ray at head height hits the head', () => {
    const hit = raycastEnemy([4, ENEMY_HEAD_LOCAL.center[1], 0], [0, 0, -1], FEET, YAW);
    expect(hit?.zone).toBe('head');
    expect(hit?.damage).toBeCloseTo(30, 6);
  });

  it('a ray at chest height hits the body', () => {
    const hit = raycastEnemy([4, 0.9, 0], [0, 0, -1], FEET, YAW);
    expect(hit?.zone).toBe('body');
    expect(hit?.damage).toBe(20);
  });

  it('a ray at the seam still resolves to one zone (body tops out at 1.28)', () => {
    const hit = raycastEnemy([4, 1.27, 0], [0, 0, -1], FEET, YAW);
    expect(hit?.zone).toBe('body');
  });

  it('shooting from above hits the head first', () => {
    const hit = raycastEnemy([4, 6, -6], [0, -1, 0], FEET, YAW);
    expect(hit?.zone).toBe('head');
    // The crown of the hit volume: head centre + its own half height.
    expect(hit?.distance).toBeCloseTo(6 - (ENEMY_HEAD_LOCAL.center[1] + ENEMY_HEAD_LOCAL.half[1]), 5);
  });

  it('a shot beside the dummy misses', () => {
    expect(raycastEnemy([4.8, 1.2, 0], [0, 0, -1], FEET, YAW)).toBeNull();
  });

  it('a shot into the floor short of the dummy misses', () => {
    // Drops 0.35 m per metre travelled: it is under the boots before it
    // reaches the dummy 6 m away.
    expect(raycastEnemy([4, 1.2, 0], [0, -0.35, -1], FEET, YAW)).toBeNull();
  });

  it('rotated dummies keep their head on top', () => {
    // Yaw +pi/2 turns the dummy to face -X; shoot it from +X in the back.
    const hit = raycastEnemy([6, ENEMY_HEAD_LOCAL.center[1], 0], [-1, 0, 0], [0, 0, 0], Math.PI / 2);
    expect(hit?.zone).toBe('head');
    const body = raycastEnemy([6, 0.9, 0], [-1, 0, 0], [0, 0, 0], Math.PI / 2);
    expect(body?.zone).toBe('body');
  });

  it('reports the impact point on the hit surface', () => {
    const hit = raycastEnemy([4, ENEMY_HEAD_LOCAL.center[1], 0], [0, 0, -1], FEET, YAW);
    expect(hit).not.toBeNull();
    const face = ENEMY_HEAD_LOCAL.half[2];
    expect(hit!.point[2]).toBeCloseTo(-6 + face, 5);
    expect(hit!.distance).toBeCloseTo(6 - face, 5);
  });
});

describe('dummy spawning', () => {
  it('has a spawn for each dummy with a level surface under it', () => {
    expect(ENEMY_SPAWNS.length).toBeGreaterThanOrEqual(3);
    for (const spawn of ENEMY_SPAWNS) {
      expect(spawn.key.length).toBeGreaterThan(0);
      expect(spawn.name.length).toBeGreaterThan(0);
      // Feet rest on the floor or on a platform top: never below the floor.
      expect(spawn.feet[1]).toBeGreaterThanOrEqual(0);
    }
  });

  it('faces the pilot spawn from every dummy', () => {
    for (const spawn of ENEMY_SPAWNS) {
      const yaw = facingYaw(spawn.feet);
      // Forward is (-sin yaw, -cos yaw); it must point at the pilot.
      const dx = PILOT.x - spawn.feet[0];
      const dz = PILOT.z - spawn.feet[2];
      const length = Math.hypot(dx, dz);
      expect(-Math.sin(yaw)).toBeCloseTo(dx / length, 6);
      expect(-Math.cos(yaw)).toBeCloseTo(dz / length, 6);
    }
  });
});

describe('dummy turning', () => {
  it('wraps the short way around the circle', () => {
    // 3.1 -> -3.1 is only +0.083 rad through pi, not -6.2 rad back.
    expect(angleDelta(3.1, -3.1)).toBeGreaterThan(0);
    const next = turnToward(3.1, -3.1, 0.05);
    expect(next).toBeGreaterThan(3.1);
    expect(Math.abs(angleDelta(next, -3.1))).toBeLessThan(Math.abs(angleDelta(3.1, -3.1)));
  });

  it('clamps to the target once inside the step', () => {
    expect(turnToward(0, 0.05, 0.2)).toBeCloseTo(0.05, 6);
  });

  it('never turns faster than the step', () => {
    const next = turnToward(0, 1.2, 0.25);
    expect(next).toBeCloseTo(0.25, 6);
  });
});

describe('enemy visibility', () => {
  it('reports what an eye-level observer can see through the level', () => {
    // Straight across the open floor: visible.
    const open = enemySightAt([0, 1.6, 6], [[0, 1.6, 2]]);
    expect(open.visible).toBe(true);
    expect(open.count).toBe(1);
    // The same two points with the centre tower between them (x -4..4, z
    // -16..-8): the pilot is behind cover and must not be visible.
    const blocked = enemySightAt([8, 1.6, -12], [[-8, 1.6, -12]]);
    expect(blocked.visible).toBe(false);
    expect(blocked.count).toBe(0);
  });

  it('counts the exposed samples and keeps the first one', () => {
    // A pilot behind 1 m cover: only the head sample clears it. The cover sits
    // at x = -5 spanning z -0.5..0.5, so an observer south of it looking north
    // sees the head over the top but not the chest or hips.
    const samples: readonly (readonly [number, number, number])[] = [
      [0, 1.6, -4],
      [0, 1.2, -4],
      [0, 0.7, -4],
    ];
    const sight = enemySightAt([0, 1.6, -8], samples);
    expect(sight.count).toBe(3);
    expect(sight.point).toEqual(samples[0]);
  });

  it('characterises the trap that made perception trace from the eye', () => {
    // A point inside a box: the slab test only reports *entries*, and a ray
    // starting inside has none, so geometry it is buried in is invisible to the
    // check. This is why enemy perception uses the eye (body centre, never
    // inside a wall) and only the tracer uses the muzzle.
    const buried = enemySightAt([0, 1.02, -12], [[0, 1.4, -20]]);
    expect(buried.visible).toBe(true);
    // Two metres short of the tower (which spans z -16..-8), the eye sees it
    // and reports the truth.
    const fromEye = enemySightAt([0, 1.6, -6], [[0, 1.4, -20]]);
    expect(fromEye.visible).toBe(false);
  });
});
