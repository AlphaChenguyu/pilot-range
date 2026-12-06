import { describe, expect, it } from 'vitest';
import { pointSegmentDistance, tracerSpan } from '../gameplay/tracer.ts';

const DIST = 30;
const STREAK = 1.0;

describe('tracerSpan', () => {
  it('heads and tails while the round is in flight', () => {
    const s = tracerSpan(5, DIST, STREAK);
    expect(s.head).toBeCloseTo(5);
    expect(s.tail).toBeCloseTo(4);
    expect(s.arrived).toBe(false);
    expect(s.done).toBe(false);
  });

  it('clamps the head at the impact point and reports arrival', () => {
    const s = tracerSpan(DIST + 0.5, DIST, STREAK);
    expect(s.head).toBeCloseTo(DIST);
    expect(s.arrived).toBe(true);
    expect(s.done).toBe(false);
  });

  it('keeps the tail flying after impact instead of freezing it', () => {
    // The regression: tail was derived from the clamped head, so it sat at
    // DIST - STREAK forever and the streak never cleared.
    const s = tracerSpan(DIST + 0.5, DIST, STREAK);
    expect(s.head).toBeCloseTo(DIST);
    expect(s.tail).toBeCloseTo(DIST - 0.5);
    expect(s.tail).toBeGreaterThan(DIST - STREAK);
    expect(s.done).toBe(false);
  });

  it('finishes once the tail clears the impact point', () => {
    const s = tracerSpan(DIST + STREAK, DIST, STREAK);
    expect(s.done).toBe(true);
  });

  it('clears a point-blank shot whose whole path fits in the streak', () => {
    const short = 0.6;
    expect(tracerSpan(0.3, short, STREAK).arrived).toBe(false);
    expect(tracerSpan(0.6, short, STREAK).arrived).toBe(true);
    // Tail is still at the muzzle here, not already past the wall.
    expect(tracerSpan(0.6, short, STREAK).done).toBe(false);
    expect(tracerSpan(short + STREAK, short, STREAK).done).toBe(true);
  });

  it('never reports a negative span', () => {
    const s = tracerSpan(0, DIST, STREAK);
    expect(s.head).toBe(0);
    expect(s.tail).toBe(0);
    expect(tracerSpan(-5, DIST, STREAK).head).toBe(0);
    expect(tracerSpan(5, -1, STREAK).done).toBe(true);
  });
});

describe('pointSegmentDistance', () => {
  it('measures perpendicular distance to the middle of a segment', () => {
    // Segment from (0,0,0) to (4,0,0); point one unit above its middle.
    expect(pointSegmentDistance(2, 1, 0, 0, 0, 0, 4, 0, 0)).toBeCloseTo(1);
    // ... and three units to the side of it.
    expect(pointSegmentDistance(2, 0, 3, 0, 0, 0, 4, 0, 0)).toBeCloseTo(3);
  });

  it('clamps to the endpoints instead of the infinite line', () => {
    // Beyond the far end: distance to that vertex, not the perpendicular.
    expect(pointSegmentDistance(7, 0, 0, 0, 0, 0, 4, 0, 0)).toBeCloseTo(3);
    expect(pointSegmentDistance(-2, 0, 0, 0, 0, 0, 4, 0, 0)).toBeCloseTo(2);
  });

  it('handles a degenerate segment', () => {
    expect(pointSegmentDistance(1, 2, 2, 0, 0, 0, 0, 0, 0)).toBeCloseTo(3);
  });

  it('separates a round flying past the ear from one aimed at the eye', () => {
    // The incoming tracer is 2 m long. A round whose path runs 0.4 m from the
    // camera is inside the cull radius; one that passes 8 m away is not.
    const past = pointSegmentDistance(0, 0, 0, -1, 0, 8, 1, 0, 8);
    expect(past).toBeCloseTo(8);
    const head = pointSegmentDistance(0, 0, 0, -0.4, 0, 0.2, 0.4, 0, 0.2);
    expect(head).toBeLessThan(0.5);
  });
});
