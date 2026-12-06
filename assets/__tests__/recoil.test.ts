import { describe, expect, it } from 'vitest';
import {
  RECOIL,
  RECOIL_REST,
  WINGMAN_RECOIL,
  bloomOffset,
  climbOfBurst,
  kickRecoil,
  recoilDegrees,
  recoverRecoil,
  riseAt,
  smoothRecoilView,
  type RecoilState,
} from '../gameplay/recoil.ts';

const DEG = 180 / Math.PI;
/** TF2's CAR: 846 rpm. */
const SHOT_DT = 0.071;

/** Fire `rounds` at `SHOT_DT`, advancing the clock at 240 Hz in between. */
function burst(rounds: number, from: RecoilState = RECOIL_REST, lateral = 0): RecoilState {
  let state = from;
  for (let shot = 0; shot < rounds; shot += 1) {
    state = kickRecoil(state, lateral);
    const frames = Math.ceil(SHOT_DT / (1 / 240));
    for (let frame = 0; frame < frames; frame += 1) state = recoverRecoil(state, 1 / 240);
  }
  return state;
}

describe('recoil curve (Titanfall 2 CAR)', () => {
  it('kicks noticeably for the first few rounds, then flattens', () => {
    expect(riseAt(1)).toBe(RECOIL.riseFast);
    expect(riseAt(RECOIL.riseFull)).toBe(RECOIL.riseFast);
    expect(riseAt(RECOIL.riseFull + RECOIL.riseTaper)).toBeCloseTo(RECOIL.riseSlow, 6);
    // The opening kick has to be several times the settled one, otherwise the
    // "noticeable upwards recoil on the first rounds" is not a thing.
    expect(RECOIL.riseFast / RECOIL.riseSlow).toBeGreaterThanOrEqual(4);
    for (let shot = 2; shot <= 40; shot += 1) {
      expect(riseAt(shot)).toBeLessThanOrEqual(riseAt(shot - 1) + 1e-12);
    }
  });

  it('is a gentle climb, not a CS pattern', () => {
    // TF2's CAR is the "laser beam" of its class: a magazine costs you a
    // couple of degrees. The CS-style pass this replaced climbed 7.3.
    const climb = climbOfBurst(30) * DEG;
    expect(climb).toBeGreaterThan(2.1);
    expect(climb).toBeLessThan(2.9);
  });

  it('does not bleed the climb away between shots', () => {
    const state = burst(30);
    expect(state.shots).toBe(30);
    expect(state.up).toBeCloseTo(climbOfBurst(30), 5);
  });
});

describe('horizontal sway', () => {
  it('is a random jitter, not a repeatable pattern', () => {
    const right = burst(10, RECOIL_REST, 1);
    const left = burst(10, RECOIL_REST, -1);
    expect(right.side).toBeCloseTo(10 * RECOIL.sideJitter, 8);
    expect(left.side).toBeCloseTo(-10 * RECOIL.sideJitter, 8);
    // Vertical is untouched by the jitter: only the sway is random.
    expect(right.up).toBeCloseTo(left.up, 10);
  });

  it('clamps whatever the caller passes', () => {
    expect(kickRecoil(RECOIL_REST, 5).side).toBeCloseTo(RECOIL.sideJitter, 8);
    expect(kickRecoil(RECOIL_REST, -5).side).toBeCloseTo(-RECOIL.sideJitter, 8);
    expect(kickRecoil(RECOIL_REST).side).toBe(0);
  });

  it('stays near vertical over a magazine', () => {
    // 30 rounds of +-sideJitter: the drift is a random walk, so it is bounded
    // by the worst case but normally well under it.
    expect(30 * RECOIL.sideJitter * DEG).toBeLessThan(2.6);
  });
});

describe('bloom', () => {
  it('is pinpoint on the first shot', () => {
    expect(RECOIL_REST.bloom).toBe(0);
    expect(bloomOffset(RECOIL_REST.bloom, 0.5, 0.5)).toEqual([0, 0]);
  });

  it('grows per round and caps out small', () => {
    let state = RECOIL_REST;
    state = kickRecoil(state);
    expect(state.bloom).toBeCloseTo(RECOIL.bloomPerShot, 8);
    for (let i = 0; i < 40; i += 1) state = kickRecoil(state);
    expect(state.bloom).toBe(RECOIL.bloomMax);
    expect(RECOIL.bloomMax * DEG).toBeLessThan(0.8);
  });

  it('stays inside the cone', () => {
    for (const u of [0, 0.25, 0.5, 0.99]) {
      for (const v of [0, 0.3, 0.75]) {
        const [yaw, pitch] = bloomOffset(RECOIL.bloomMax, u, v);
        expect(Math.hypot(yaw, pitch)).toBeLessThanOrEqual(RECOIL.bloomMax + 1e-9);
      }
    }
    expect(bloomOffset(0.01, 0.5, 0.5)).toEqual(bloomOffset(0.01, 0.5, 0.5));
  });
});

describe('recovery', () => {
  it('holds the climb for the delay, then falls back to rest', () => {
    const fired = kickRecoil(kickRecoil(RECOIL_REST));
    const held = recoverRecoil(fired, RECOIL.recoverDelay * 0.9);
    expect(held.up).toBeCloseTo(fired.up, 10);

    let state = held;
    for (let i = 0; i < 120; i += 1) state = recoverRecoil(state, 1 / 60);
    expect(state.up).toBeCloseTo(0, 6);
    expect(state.side).toBeCloseTo(0, 6);
    expect(state.bloom).toBe(0);
    expect(state.shots).toBe(0);
  });

  it('closes the cone sooner than it drops the climb', () => {
    const state = kickRecoil(kickRecoil(kickRecoil(RECOIL_REST)));
    let t = 0;
    let current = state;
    while (current.bloom > 0 && t < 2) {
      current = recoverRecoil(current, 1 / 240);
      t += 1 / 240;
    }
    expect(t).toBeLessThan(0.6);
    expect(current.up).toBeGreaterThan(0);
  });

  it('reports degrees for the readout', () => {
    const [up, side] = recoilDegrees(burst(30, RECOIL_REST, 1));
    expect(up).toBeGreaterThan(2);
    expect(up).toBeLessThan(3);
    expect(side).toBeGreaterThan(2);
    expect(side).toBeLessThan(2.6);
  });
});

describe('camera easing (the view, not the logic)', () => {
  it('is an exact pass-through when the weapon asks for no easing', () => {
    const target = kickRecoil(RECOIL_REST, 0.5);
    const view = smoothRecoilView(RECOIL_REST, target, 1 / 240, {
      ...RECOIL,
      viewSmooth: 0,
    });
    expect(view.up).toBe(target.up);
    expect(view.side).toBe(target.side);
  });

  it('leaves a Wingman kick to arrive over several frames', () => {
    const target = kickRecoil(RECOIL_REST, 0, WINGMAN_RECOIL);
    // The logic layer is untouched: one round still costs the full 1.7 deg.
    expect(target.up).toBeCloseTo(WINGMAN_RECOIL.riseFast, 10);

    const first = smoothRecoilView(RECOIL_REST, target, 1 / 120, WINGMAN_RECOIL);
    // The old camera took 100% of the rise in the shot frame; an eased camera
    // must hand most of it to the following frames, or it reads as a teleport.
    expect(first.up / target.up).toBeGreaterThan(0.1);
    expect(first.up / target.up).toBeLessThan(0.4);
  });

  it('approaches monotonically and never overshoots the kick', () => {
    const target = kickRecoil(RECOIL_REST, 1, WINGMAN_RECOIL);
    let view = RECOIL_REST;
    let previous = 0;
    for (let frame = 0; frame < 100; frame += 1) {
      view = smoothRecoilView(view, target, 1 / 240, WINGMAN_RECOIL);
      expect(view.up).toBeGreaterThanOrEqual(previous - 1e-12);
      expect(view.up).toBeLessThanOrEqual(target.up + 1e-12);
      expect(Math.abs(view.side)).toBeLessThanOrEqual(Math.abs(target.side) + 1e-12);
      previous = view.up;
    }
    // ~0.42 s is 8 time constants: the view is on the target by then.
    expect(view.up).toBeCloseTo(target.up, 3);
    expect(view.side).toBeCloseTo(target.side, 3);
  });

  it('follows the fall, so recovery is eased too', () => {
    // Raised view, target already back at rest: the camera has to come down
    // rather than snap.
    const raised: RecoilState = { ...RECOIL_REST, up: WINGMAN_RECOIL.riseFast, shots: 1 };
    const one = smoothRecoilView(raised, RECOIL_REST, 1 / 120, WINGMAN_RECOIL);
    expect(one.up).toBeGreaterThan(0);
    expect(one.up).toBeLessThan(raised.up);
  });
});
