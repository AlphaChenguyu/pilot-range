import { describe, expect, it } from 'vitest';
import { projectToScreen, viewBasis } from '../gameplay/damage-pop.ts';

const IDENTITY = [0, 0, 0, 1] as const;
const HALF_PI = Math.PI / 2;

/** Vertical FOV of the scene camera (BASE_FOV in gameplay.ts). */
const FOV = 1.28;
const ASPECT = 16 / 9;
const EYE = [0, 1.6, 0] as const;

describe('damage number projection', () => {
  it('puts a point straight ahead on the crosshair', () => {
    const basis = viewBasis(IDENTITY);
    const p = projectToScreen(EYE, basis, [0, 1.6, -10], FOV, ASPECT);
    expect(p.x).toBeCloseTo(50, 5);
    expect(p.y).toBeCloseTo(50, 5);
    expect(p.onScreen).toBe(true);
  });

  it('maps +X to the right half and +Y to the upper half', () => {
    const basis = viewBasis(IDENTITY);
    const right = projectToScreen(EYE, basis, [2, 1.6, -10], FOV, ASPECT);
    const up = projectToScreen(EYE, basis, [0, 3.6, -10], FOV, ASPECT);
    expect(right.x).toBeGreaterThan(50);
    expect(right.y).toBeCloseTo(50, 5);
    expect(up.y).toBeLessThan(50);
    expect(up.x).toBeCloseTo(50, 5);
  });

  it('is symmetric: mirrored points sit mirrored about the centre', () => {
    const basis = viewBasis(IDENTITY);
    const left = projectToScreen(EYE, basis, [-1.5, 1.6, -8], FOV, ASPECT);
    const right = projectToScreen(EYE, basis, [1.5, 1.6, -8], FOV, ASPECT);
    expect(left.x + right.x).toBeCloseTo(100, 5);
  });

  it('scales the same screen angle with distance, not with metres', () => {
    const basis = viewBasis(IDENTITY);
    const near = projectToScreen(EYE, basis, [1, 1.6, -5], FOV, ASPECT);
    const far = projectToScreen(EYE, basis, [2, 1.6, -10], FOV, ASPECT);
    // Same offset/range ratio -> same pixel offset.
    expect(near.x).toBeCloseTo(far.x, 5);
  });

  it('follows the yawed camera instead of the world axes', () => {
    // Yaw -90 deg: the camera now looks down -X, so a point on -X is centred.
    const yawQuat = [0, Math.sin(-HALF_PI / 2), 0, Math.cos(-HALF_PI / 2)] as const;
    const basis = viewBasis(yawQuat);
    const ahead = projectToScreen(EYE, basis, [-10, 1.6, 0], FOV, ASPECT);
    expect(ahead.x).toBeCloseTo(50, 5);
    expect(ahead.y).toBeCloseTo(50, 5);
  });

  it('banks with the camera roll (wall run) instead of staying screen-aligned', () => {
    // 30 deg roll about +Z: a point above and ahead of the eye leans sideways.
    const angle = Math.PI / 6;
    const rollQuat = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] as const;
    const basis = viewBasis(rollQuat);
    const above = projectToScreen(EYE, basis, [0, 3.6, -6], FOV, ASPECT);
    expect(Math.abs(above.x - 50)).toBeGreaterThan(5);
  });

  it('clamps a point behind the eye onto the crosshair', () => {
    const basis = viewBasis(IDENTITY);
    const behind = projectToScreen(EYE, basis, [0, 1.6, 5], FOV, ASPECT);
    expect(behind).toEqual({ x: 50, y: 50, onScreen: false });
  });

  it('survives a camera that has not synced its aspect', () => {
    const basis = viewBasis(IDENTITY);
    const p = projectToScreen(EYE, basis, [2, 1.6, -10], FOV, 0);
    expect(Number.isFinite(p.x)).toBe(true);
    expect(p.x).toBeGreaterThan(50);
  });

  it('keeps far-off-screen hits inside the viewport edges', () => {
    const basis = viewBasis(IDENTITY);
    const p = projectToScreen(EYE, basis, [40, 1.6, -1], FOV, ASPECT);
    expect(p.x).toBeLessThanOrEqual(97);
    expect(p.onScreen).toBe(false);
  });
});
