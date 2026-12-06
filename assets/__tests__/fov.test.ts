import { describe, expect, it } from 'vitest';
import {
  FOV_APPROACH,
  FOV_SLIDE_DIP,
  FOV_SPEED_FLOOR,
  FOV_SPEED_GAIN,
  FOV_SPEED_MAX,
  approachFov,
  targetFov,
} from '../gameplay/fov.ts';

const BASE = 1.28;
/** Sprint speed, the speed the pilot reaches most often. */
const SPRINT = 8.6;

describe('fov target', () => {
  it('leaves the lens alone at rest and while walking', () => {
    expect(targetFov(BASE, 0, false)).toBeCloseTo(BASE, 9);
    expect(targetFov(BASE, 5.8, false)).toBeCloseTo(BASE, 9);
    expect(targetFov(BASE, FOV_SPEED_FLOOR, false)).toBeCloseTo(BASE, 9);
  });

  it('widens with speed and stops at the cap', () => {
    const sprint = targetFov(BASE, SPRINT, false);
    expect(sprint).toBeGreaterThan(BASE);
    expect(sprint - BASE).toBeCloseTo((SPRINT - FOV_SPEED_FLOOR) * FOV_SPEED_GAIN, 9);
    // The lens caps at ~11.6 m/s, and the movement cap (11.2) sits just under
    // it; 13 is comfortably past both, so the lens must be pinned by then.
    expect(targetFov(BASE, 13, false) - BASE).toBeCloseTo(FOV_SPEED_MAX, 9);
    expect(targetFov(BASE, 40, false) - BASE).toBeCloseTo(FOV_SPEED_MAX, 9);
  });

  it('pulls the lens in for a slide', () => {
    expect(targetFov(BASE, FOV_SPEED_FLOOR, true) - BASE).toBeCloseTo(FOV_SLIDE_DIP, 9);
  });
});

describe('fov smoothing', () => {
  it('never carries a visible share of the kick in one frame', () => {
    const target = targetFov(BASE, SPRINT, false);
    let fov = BASE;
    let maxStep = 0;
    for (let i = 0; i < 30; i += 1) {
      const next = approachFov(fov, target, 1 / 60);
      maxStep = Math.max(maxStep, Math.abs(next - fov));
      fov = next;
    }
    const delta = target - BASE;
    // A 60 Hz frame may not spend more than a fifth of the whole kick, which
    // is what turns the old one-frame punch into a ~0.25 s ramp.
    expect(maxStep).toBeLessThan(delta * 0.2);
    expect(fov).toBeGreaterThan(target - delta * 0.05);
  });

  it('approaches without ever overshooting', () => {
    let fov = BASE;
    const target = targetFov(BASE, 13, false);
    for (let i = 0; i < 240; i += 1) {
      fov = approachFov(fov, target, 1 / 60);
      expect(fov).toBeLessThanOrEqual(target + 1e-12);
    }
    expect(fov).toBeCloseTo(target, 2);
  });

  it('is frame-rate independent', () => {
    const target = targetFov(BASE, SPRINT, false);
    let slow = BASE;
    for (let i = 0; i < 15; i += 1) slow = approachFov(slow, target, 1 / 60);
    let fast = BASE;
    for (let i = 0; i < 30; i += 1) fast = approachFov(fast, target, 1 / 120);
    expect(fast).toBeCloseTo(slow, 6);
  });

  it('does not apply a whole stall in one frame', () => {
    const target = targetFov(BASE, SPRINT, false);
    const stall = approachFov(BASE, target, 4);
    const clamped = approachFov(BASE, target, 0.25);
    expect(stall).toBeCloseTo(clamped, 12);
    expect(stall).toBeLessThan(target);
  });

  it('settles on the target when the pilot stops', () => {
    let fov = targetFov(BASE, 13, false);
    for (let i = 0; i < 120; i += 1) fov = approachFov(fov, BASE, 1 / 60);
    expect(fov).toBeCloseTo(BASE, 3);
  });

  it('survives garbage input', () => {
    expect(approachFov(Number.NaN, 1.3, 1 / 60)).toBe(1.3);
    expect(approachFov(1.3, Number.NaN, 1 / 60)).toBe(1.3);
    expect(approachFov(1.3, 1.4, 0)).toBe(1.3);
    expect(approachFov(1.3, 1.4, -1)).toBe(1.3);
  });

  it('has a rate fast enough to track a wall kick', () => {
    // 95% inside half a second: a wall kick's speed spike still reads as speed
    // rather than as a lagging lens.
    const target = targetFov(BASE, 13, false);
    let fov = BASE;
    for (let i = 0; i < 30; i += 1) fov = approachFov(fov, target, 1 / 60);
    expect((fov - BASE) / (target - BASE)).toBeGreaterThan(0.93);
    expect(FOV_APPROACH).toBeGreaterThan(3);
  });
});
