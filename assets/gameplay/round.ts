/**
 * 一局的骨架：波次表 + 阶段转移。
 *
 * 纯数据 + 纯函数，不碰 world、不碰时间。理由是这些规则要能被单测钉死：
 * "第 3 波清完该赢"、"空档 3 秒"、"重试回第 1 波"这类判断一旦写进 tick 循环，
 * 就只能靠跑一局来验证，而跑一局又依赖瞄准和随机。
 *
 * 现状：`sandbox` 是原来那个无限复活的靶场，`run` 才是真正的一局。
 */

/** 每波敌人数量。长度就是总波数。 */
export const WAVE_COUNTS: readonly number[] = [4, 5, 6];

/** 一波清空到下一波出现之间的空档，秒。3 s 是"够喘口气、又不至于以为卡死"的值。 */
export const WAVE_GAP_SECONDS = 3;

export type RoundMode = 'sandbox' | 'run';

/**
 * - `sandbox`：老靶场。敌人无限复活，没有胜负。
 * - `wave`：当前波正在进行。
 * - `gap`：本波清空，等下一波进场。
 * - `victory` / `defeat`：一局结束，等玩家重试。
 */
export type RoundPhase = 'sandbox' | 'wave' | 'gap' | 'victory' | 'defeat';

export interface RoundState {
  readonly mode: RoundMode;
  readonly phase: RoundPhase;
  /** 0 起算的波次下标。 */
  readonly waveIndex: number;
  /** `gap` 阶段剩余秒数。 */
  readonly gapTimer: number;
}

/** 靶场：没有波次概念，但所有敌人都在场。 */
export function sandboxRound(): RoundState {
  return { mode: 'sandbox', phase: 'sandbox', waveIndex: 0, gapTimer: 0 };
}

/** 一局的开头：第 1 波，立刻进场。 */
export function startRound(): RoundState {
  return { mode: 'run', phase: 'wave', waveIndex: 0, gapTimer: 0 };
}

export function isLastWave(waveIndex: number): boolean {
  return waveIndex >= WAVE_COUNTS.length - 1;
}

/** 当前这一波应当在场上的敌人数；非战斗阶段返回 0。 */
export function waveSize(waveIndex: number): number {
  return WAVE_COUNTS[waveIndex] ?? WAVE_COUNTS[WAVE_COUNTS.length - 1] ?? 0;
}

/**
 * 这一波在出生点表里的起始下标。
 *
 * 三波的点是**分段排布**的：0..3 是竞技场 A 的四个点，4..8 是竞技场 B 的五个，
 * 9..14 是终局六个。按波取"自己那一段"，而不是"从头取前 N 个" ——
 * 后者会让第 2 波把第 1 波的四个点再加上一个新点，等于敌人越打越退。
 */
export function waveSpawnStart(waveIndex: number): number {
  let start = 0;
  for (let i = 0; i < waveIndex && i < WAVE_COUNTS.length; i += 1) start += WAVE_COUNTS[i] ?? 0;
  return start;
}

/**
 * 这一波打空了。
 *
 * 最后一波清空就是胜利，否则进入空档。除了 `wave`，其他阶段一律原样返回 ——
 * 已结束的一局不会被一次误触发的"全灭"再推进一次。
 */
export function onWaveCleared(state: RoundState): RoundState {
  if (state.phase !== 'wave') return state;
  if (isLastWave(state.waveIndex)) {
    return { ...state, phase: 'victory', gapTimer: 0 };
  }
  return { ...state, phase: 'gap', gapTimer: WAVE_GAP_SECONDS };
}

/** 空档倒计时；归零后进入下一波。 */
export function tickGap(state: RoundState, dt: number): RoundState {
  if (state.phase !== 'gap') return state;
  const left = state.gapTimer - Math.max(0, dt);
  if (left > 0) return { ...state, gapTimer: left };
  return { mode: state.mode, phase: 'wave', waveIndex: state.waveIndex + 1, gapTimer: 0 };
}

/** 玩家血量归零。靶场不判负（它照旧原地复活）。 */
export function onPlayerDown(state: RoundState): RoundState {
  if (state.mode !== 'run') return state;
  if (state.phase === 'victory' || state.phase === 'defeat') return state;
  return { ...state, phase: 'defeat', gapTimer: 0 };
}

/** 一局是否已经结束（此时 AI 仍可跑，但波次逻辑不再推进）。 */
export function isRoundOver(state: RoundState): boolean {
  return state.phase === 'victory' || state.phase === 'defeat';
}

/** HUD 上的一行字：`WAVE 2/3 · 5 LEFT`、`NEXT WAVE 2s`、`VICTORY`。 */
export function waveLabel(state: RoundState, aliveCount: number): string {
  if (state.phase === 'sandbox') return '';
  if (state.phase === 'victory') return 'VICTORY';
  if (state.phase === 'defeat') return 'DEFEAT';
  const wave = `${state.waveIndex + 1}/${WAVE_COUNTS.length}`;
  if (state.phase === 'gap') return `WAVE ${wave} CLEARED · NEXT ${Math.ceil(state.gapTimer)}s`;
  return `WAVE ${wave} · ${aliveCount} LEFT`;
}
