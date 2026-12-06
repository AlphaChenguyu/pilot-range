import { describe, expect, it } from 'vitest';
import {
  AIM_SPREAD_MAX,
  ENEMY_ACCURACY,
  STANDING_PILOT,
  accuracyForLag,
  accuracyForVisibility,
  aimSpread,
  enemyMuzzle,
  enemySight,
  facingYaw,
  lagFactor,
  leadError,
  pilotSamples,
  postureFactor,
  sampleTrack,
} from '../gameplay/combat.ts';

/**
 * Enemy fire is a real hitscan: the round leaves the rifle muzzle and only
 * exists if that line reaches some part of the pilot. These cases pin the
 * geometry that the dummy AI depends on, so "he shot me through a wall" has a
 * reproducible answer instead of a vibe.
 */
describe('enemy line of sight', () => {
  it('leaves the muzzle, not the eye', () => {
    const forward = enemyMuzzle([0, 0, 0], 0);
    // Rifle is authored at local (0.3, 1.02, -0.24); yaw 0 keeps local axes.
    expect(forward[0]).toBeCloseTo(0.3, 6);
    expect(forward[1]).toBeCloseTo(1.02, 6);
    expect(forward[2]).toBeCloseTo(-0.24, 6);

    // Yaw +pi/2 turns local -Z toward -X, so the barrel offset swaps axes.
    const turned = enemyMuzzle([0, 0, 0], Math.PI / 2);
    expect(turned[0]).toBeCloseTo(-0.24, 6);
    expect(turned[2]).toBeCloseTo(-0.3, 6);
  });

  it('sees a pilot standing in the open', () => {
    const eye = [0, 1.62, 2] as const;
    const sight = enemySight([0, 0, 8], facingYaw([0, 0, 8], eye), pilotSamples(eye));
    expect(sight.visible).toBe(true);
    expect(sight.count).toBe(3);
    expect(sight.point?.[1]).toBeCloseTo(1.62, 6);
  });

  it('cannot see a pilot behind the west tower', () => {
    // The tower body spans x -13..-9, z 12..16 and tops out at 4 m: a pilot at
    // z=8 standing behind it is inside the shadow of a solid block.
    const eye = [-11, 1.62, 8] as const;
    const sight = enemySight([-11, 0, 18], facingYaw([-11, 0, 18], eye), pilotSamples(eye));
    expect(sight.visible).toBe(false);
    expect(sight.count).toBe(0);
  });

  it('still cannot see the pilot a metre further back', () => {
    const eye = [-11, 1.62, 6] as const;
    const sight = enemySight([-11, 0, 18], facingYaw([-11, 0, 18], eye), pilotSamples(eye));
    expect(sight.visible).toBe(false);
  });

  it('exposes only the head over a 1 m cover block', () => {
    // `low-wall` tops out at y=1.0 (spans x -4..6 at z 15.5..16.5): eyes
    // (1.62) and chest (1.17) clear it, hips (0.67) do not.
    const eye = [1, 1.62, 13] as const;
    const sight = enemySight([1, 0, 19], facingYaw([1, 0, 19], eye), pilotSamples(eye));
    expect(sight.visible).toBe(true);
    expect(sight.count).toBe(2);
    expect(sight.point?.[1]).toBeCloseTo(1.62, 6);
  });

  it('hits a sliver less often than a full silhouette', () => {
    expect(accuracyForVisibility(0)).toBe(0);
    expect(accuracyForVisibility(1)).toBeLessThan(accuracyForVisibility(2));
    expect(accuracyForVisibility(2)).toBeLessThan(accuracyForVisibility(3));
    expect(accuracyForVisibility(3)).toBeCloseTo(ENEMY_ACCURACY, 6);
  });
});

/**
 * Aim lag: a dummy does not track the pilot, it reads the pilot's position
 * back a fraction of a second late and shoots into a small area around that
 * memory. Everything about "the AI aims too well" follows from this one idea —
 * standing still is easy to hit, moving is not.
 */
describe('enemy aim lag', () => {
  const track = [
    { t: 1.0, p: [0, 1.62, 0] as const },
    { t: 1.1, p: [1, 1.62, 0] as const },
    { t: 1.2, p: [2, 1.62, 0] as const },
  ];

  it('reads the pilot back in time, interpolating between samples', () => {
    expect(sampleTrack(track, 1.0)?.[0]).toBeCloseTo(0, 6);
    expect(sampleTrack(track, 1.05)?.[0]).toBeCloseTo(0.5, 6);
    expect(sampleTrack(track, 1.15)?.[0]).toBeCloseTo(1.5, 6);
  });

  it('clamps instead of inventing history', () => {
    expect(sampleTrack(track, 0.2)?.[0]).toBeCloseTo(0, 6);
    expect(sampleTrack(track, 9)?.[0]).toBeCloseTo(2, 6);
    expect(sampleTrack([], 1)).toBeNull();
  });

  it('lag error is zero for a stationary pilot and speed x lag otherwise', () => {
    expect(leadError([3, 1.6, 4], [3, 1.6, 4])).toBe(0);
    // 10 m/s for 0.16 s -> 1.6 m behind.
    expect(leadError([0, 0, 0], [1.6, 0, 0])).toBeCloseTo(1.6, 6);
  });

  it('hit chance decays smoothly with the lead error', () => {
    expect(lagFactor(0)).toBeCloseTo(1, 6);
    expect(lagFactor(1)).toBeLessThan(lagFactor(0.5));
    expect(lagFactor(4)).toBeLessThan(lagFactor(1));
    // Never zero: a lucky round can still find you.
    expect(lagFactor(50)).toBeGreaterThan(0);
  });

  it('gives a standing pilot the full accuracy and nothing more', () => {
    expect(accuracyForLag(3, 0)).toBeCloseTo(ENEMY_ACCURACY, 6);
    expect(accuracyForLag(0, 0)).toBe(0);
  });

  it('drops a wall runner to a fraction of the standing hit rate', () => {
    const standing = accuracyForLag(3, 0);
    // 10 m/s with a 0.16 s reaction time is 1.6 m of lead error.
    const wall = accuracyForLag(3, leadError([0, 0, 0], [1.6, 0, 0]), 0.85);
    expect(wall).toBeLessThan(standing * 0.3);
    expect(wall).toBeLessThan(0.12);
    // A sprint trails less than a wall run, so it is hit only slightly more.
    const sprint = accuracyForLag(3, 8.6 * 0.16, 1);
    expect(sprint).toBeLessThan(standing * 0.35);
  });

  it('grows the aim area with range, up to a cap', () => {
    expect(aimSpread(0)).toBeLessThan(aimSpread(20));
    expect(aimSpread(500)).toBeCloseTo(AIM_SPREAD_MAX, 6);
  });

  it('treats a rolled body as a smaller target', () => {
    const still = postureFactor(STANDING_PILOT);
    const wall = postureFactor({ ...STANDING_PILOT, speed: 10, wallRun: true });
    expect(wall).toBeLessThan(still);
    expect(accuracyForLag(3, 0, wall)).toBeLessThan(accuracyForLag(3, 0, still));
  });
});
