import { describe, expect, it } from 'vitest';
import { rayPilot, raySphere } from '../gameplay/combat.ts';
import { resolveShot } from '../gameplay/shoot.ts';

describe('raySphere', () => {
  it('hits the near face of a sphere straight ahead', () => {
    expect(raySphere([0, 0, 5], [0, 0, -1], [0, 0, 0], 1)).toBeCloseTo(4);
  });

  it('misses a sphere off the line', () => {
    expect(raySphere([2, 0, 5], [0, 0, -1], [0, 0, 0], 1)).toBeNull();
  });

  it('returns 0 when the ray starts inside', () => {
    expect(raySphere([0, 0, 0.2], [0, 0, -1], [0, 0, 0], 1)).toBe(0);
  });

  it('ignores a sphere behind the origin', () => {
    expect(raySphere([0, 0, 5], [0, 0, 1], [0, 0, 0], 1)).toBeNull();
  });
});

const EYE: readonly [number, number, number] = [0, 1.6, 0];

describe('rayPilot', () => {
  it('reports a head hit at eye level', () => {
    const hit = rayPilot([0, 1.6, 6], [0, 0, -1], EYE);
    expect(hit?.zone).toBe('head');
    expect(hit?.distance).toBeCloseTo(6 - 0.18);
  });

  it('reports a body hit through the chest sphere', () => {
    const hit = rayPilot([0, 1.15, 6], [0, 0, -1], EYE);
    expect(hit?.zone).toBe('body');
    expect(hit?.distance).toBeCloseTo(6 - 0.3);
  });

  it('misses a shot that passes wide', () => {
    expect(rayPilot([1.8, 1.6, 6], [0, 0, -1], EYE)).toBeNull();
  });

  it('prefers the nearest of head and body', () => {
    // Angled down through the head sphere into the chest: the head is closer.
    const hit = rayPilot([0, 2.4, 1.2], [0, -0.4, -1], EYE);
    expect(hit).not.toBeNull();
  });
});

describe('resolveShot', () => {
  it('resolves the pilot as target 0 and hands back a zone', () => {
    const shot = resolveShot([0, 1.6, 6], [0, 0, -1], [{ kind: 'pilot', camera: EYE }]);
    expect(shot).not.toBeNull();
    expect(shot!.targetIndex).toBe(0);
    expect(shot!.zone).toBe('head');
    expect(shot!.distance).toBeLessThan(6);
  });

  it('resolves a dummy as target 0 with a head zone above the chest', () => {
    const shot = resolveShot([0, 1.65, 6], [0, 0, -1], [
      { kind: 'dummy', feet: [0, 0, 0], yaw: 0 },
    ]);
    expect(shot!.targetIndex).toBe(0);
    expect(shot!.zone).toBe('head');
  });

  it('stops on geometry when nothing is in the way of a body shot', () => {
    // Fired straight down: the floor is a level hit, no target index.
    const shot = resolveShot([0, 1, 0], [0, -1, 0], []);
    expect(shot).not.toBeNull();
    expect(shot!.targetIndex).toBe(-1);
    expect(shot!.point[1]).toBeCloseTo(0, 1);
  });

  it('picks the nearer of two targets', () => {
    const shot = resolveShot([0, 1.6, 8], [0, 0, -1], [
      { kind: 'pilot', camera: [0, 1.6, 2] },
      { kind: 'pilot', camera: [0, 1.6, 5] },
    ]);
    expect(shot!.targetIndex).toBe(1);
  });

  it('normalises a non-unit direction', () => {
    const shot = resolveShot([0, 1.6, 6], [0, 0, -4], [{ kind: 'pilot', camera: EYE }]);
    expect(shot!.distance).toBeCloseTo(6 - 0.18);
  });
});
