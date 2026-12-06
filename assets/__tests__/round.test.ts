import { waveSpawnStart } from '../gameplay/round.ts';
import { describe, expect, it } from 'vitest';
import {
  WAVE_COUNTS,
  WAVE_GAP_SECONDS,
  isLastWave,
  isRoundOver,
  onPlayerDown,
  onWaveCleared,
  sandboxRound,
  startRound,
  tickGap,
  waveLabel,
  waveSize,
  type RoundState,
} from '../gameplay/round.ts';

/**
 * The round rules, without a world. Every assertion here is one the wave
 * system relies on: if "clear the last wave" ever stops meaning victory, this
 * file goes red before anyone has to play a round to find out.
 */
describe('round phases', () => {
  it('starts a run on wave 1 and a sandbox with no waves', () => {
    const run = startRound();
    expect(run.mode).toBe('run');
    expect(run.phase).toBe('wave');
    expect(run.waveIndex).toBe(0);
    expect(waveSize(0)).toBe(WAVE_COUNTS[0]);

    const sandbox = sandboxRound();
    expect(sandbox.phase).toBe('sandbox');
    expect(waveLabel(sandbox, 4)).toBe('');
  });

  it('advances wave -> gap -> wave, and stops after the last wave', () => {
    let state: RoundState = startRound();

    state = onWaveCleared(state);
    expect(state.phase).toBe('gap');
    expect(state.gapTimer).toBe(WAVE_GAP_SECONDS);

    state = tickGap(state, WAVE_GAP_SECONDS - 0.5);
    expect(state.phase).toBe('gap');

    state = tickGap(state, 1);
    expect(state.phase).toBe('wave');
    expect(state.waveIndex).toBe(1);

    // Clear wave 2 -> gap -> wave 3.
    state = tickGap(onWaveCleared(state), WAVE_GAP_SECONDS);
    expect(state.waveIndex).toBe(2);
    expect(isLastWave(state.waveIndex)).toBe(true);

    // Clearing the last wave ends the round instead of opening a gap.
    state = onWaveCleared(state);
    expect(state.phase).toBe('victory');
    expect(isRoundOver(state)).toBe(true);
  });

  it('ignores a second "cleared" once the round is over', () => {
    // Walk all three waves out, then report one extra clear on the result.
    let state: RoundState = startRound();
    for (let wave = 0; wave < WAVE_COUNTS.length; wave += 1) {
      state = onWaveCleared(state);
      if (state.phase === 'gap') state = tickGap(state, WAVE_GAP_SECONDS);
    }
    expect(state.phase).toBe('victory');
    const won = state;
    // A stray kill notification must not push a finished round anywhere.
    expect(onWaveCleared(won)).toBe(won);
  });

  it('only loses in run mode', () => {
    const down = onPlayerDown(startRound());
    expect(down.phase).toBe('defeat');

    const sandbox = onPlayerDown(sandboxRound());
    expect(sandbox.phase).toBe('sandbox');
  });

  it('keeps the HUD line in step with the phase', () => {
    expect(waveLabel(startRound(), 4)).toBe(`WAVE 1/${WAVE_COUNTS.length} · 4 LEFT`);
    const gap = onWaveCleared(startRound());
    expect(waveLabel(gap, 0)).toBe(`WAVE 1/${WAVE_COUNTS.length} CLEARED · NEXT ${WAVE_GAP_SECONDS}s`);
    expect(waveLabel(onPlayerDown(startRound()), 0)).toBe('DEFEAT');
  });
});

describe('wave spawn slices', () => {
  it('gives every wave its own run of the spawn table', () => {
    // The table is laid out stage by stage: 4 in arena A, 5 in arena B, 6 at the
    // finale. "First N" would keep wave 1's posts alive into wave 2.
    expect(waveSpawnStart(0)).toBe(0);
    expect(waveSpawnStart(1)).toBe(WAVE_COUNTS[0]);
    expect(waveSpawnStart(2)).toBe(WAVE_COUNTS[0]! + WAVE_COUNTS[1]!);
    // Out of range clamps to the last wave instead of running off the end.
    expect(waveSpawnStart(9)).toBe(WAVE_COUNTS.reduce((a, b) => a + b, 0));
  });
});
