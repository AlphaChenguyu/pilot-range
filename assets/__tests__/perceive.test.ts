import { describe, expect, it } from 'vitest';
import { acquireTime, inViewCone, visibilityScore } from '../gameplay/perceive.ts';

const EYE: readonly [number, number, number] = [0, 1.6, 0];
const HALF_H = 1.05; // 60 degrees each side
const HALF_V = 0.61; // 35 degrees

/** A point `dist` metres away at `angle` radians off the facing, yaw 0. */
const at = (angle: number, dist: number, dy = 0): readonly [number, number, number] => [
  Math.sin(angle) * dist,
  1.6 + dy,
  -Math.cos(angle) * dist,
];

describe('inViewCone', () => {
  it('sees straight ahead', () => {
    expect(inViewCone(0, EYE, at(0, 10), HALF_H, HALF_V)).toBe(true);
  });

  it('sees inside the horizontal cone and not outside it', () => {
    expect(inViewCone(0, EYE, at(0.9, 10), HALF_H, HALF_V)).toBe(true);
    expect(inViewCone(0, EYE, at(1.2, 10), HALF_H, HALF_V)).toBe(false);
    // Mirrored: the cone is symmetric.
    expect(inViewCone(0, EYE, at(-0.9, 10), HALF_H, HALF_V)).toBe(true);
    expect(inViewCone(0, EYE, at(-1.2, 10), HALF_H, HALF_V)).toBe(false);
  });

  it('does not see behind itself', () => {
    // The whole point: a pilot at the dummy's back is invisible without a turn.
    expect(inViewCone(0, EYE, at(Math.PI, 6), HALF_H, HALF_V)).toBe(false);
    expect(inViewCone(0, EYE, at(Math.PI * 0.75, 6), HALF_H, HALF_V)).toBe(false);
  });

  it('rotates with the yaw', () => {
    // Facing +X (yaw = -pi/2) should flip which side of the arena counts.
    const yawRight = -Math.PI / 2;
    const ahead = [10, 1.6, 0] as const; // +X
    const behind = [-10, 1.6, 0] as const; // -X
    expect(inViewCone(yawRight, EYE, ahead, HALF_H, HALF_V)).toBe(true);
    expect(inViewCone(yawRight, EYE, behind, HALF_H, HALF_V)).toBe(false);
  });

  it('filters by vertical angle', () => {
    // Almost straight up (a wall-run ledge overhead) is outside a 35 degree cone.
    expect(inViewCone(0, EYE, [0, 14, -0.5], HALF_H, HALF_V)).toBe(false);
    // A ledge 2 m up at 8 m out is ~14 degrees: inside.
    expect(inViewCone(0, EYE, [0, 3.6, -8], HALF_H, HALF_V)).toBe(true);
    // A pilot 6 m above at 4 m out is ~56 degrees: outside.
    expect(inViewCone(0, EYE, [0, 7.6, -4], HALF_H, HALF_V)).toBe(false);
  });

  it('treats a target on top of the eye as seen', () => {
    expect(inViewCone(0, EYE, EYE, HALF_H, HALF_V)).toBe(true);
  });
});

describe('visibilityScore', () => {
  it('scales with how much of the body is exposed', () => {
    const full = visibilityScore(3, 5, 45);
    const half = visibilityScore(2, 5, 45);
    const sliver = visibilityScore(1, 5, 45);
    expect(full).toBeGreaterThan(half);
    expect(half).toBeGreaterThan(sliver);
    expect(sliver).toBeGreaterThan(0);
  });

  it('never reaches zero for an exposed target', () => {
    expect(visibilityScore(1, 45, 45)).toBeGreaterThan(0);
  });

  it('discounts distance but keeps a readable floor', () => {
    expect(visibilityScore(3, 1, 45)).toBeCloseTo(1, 1);
    expect(visibilityScore(3, 45, 45)).toBeCloseTo(0.4, 1);
  });

  it('is zero when nothing is exposed', () => {
    expect(visibilityScore(0, 5, 45)).toBe(0);
  });
});

describe('acquireTime', () => {
  it('is fastest for a full close look and much slower for a distant sliver', () => {
    const quick = acquireTime(1, 0.35);
    const slow = acquireTime(visibilityScore(1, 44, 45), 0.35);
    expect(quick).toBeCloseTo(0.35, 2);
    expect(slow).toBeGreaterThan(quick * 2);
    expect(slow).toBeLessThan(quick * 4);
  });

  it('never goes negative or infinite', () => {
    expect(acquireTime(0, 0.35)).toBeGreaterThan(0);
    expect(Number.isFinite(acquireTime(0, 0.35))).toBe(true);
    expect(acquireTime(2, 0.35)).toBeCloseTo(0.35, 2);
  });
});
