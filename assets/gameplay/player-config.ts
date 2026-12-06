/**
 * Player-facing configuration: settings, perks and progression.
 *
 * The presentation realm owns the widgets; this module owns the RULES, exactly
 * like gm.ts does for the debug knobs. The Engine realm keeps the live copy and
 * applies it, so a stale or malicious widget can never write an illegal value.
 *
 * Design invariant: DEFAULTS reproduce the shipped game byte for byte.
 *   - sensitivity 0.0022 === LOOK_SENSITIVITY in gameplay.ts
 *   - fov 73 degrees  === BASE_FOV (1.28 rad) rounded for the widget
 *   - every perk at 0 rank, so all multipliers are exactly 1
 * That way an untouched config cannot change a single existing probe result.
 */

/** Channel the presentation realm sends player config on (reverse direction). */
export const PLAYER_CHANNEL = 'pilot/player';

/** Six perks, each with three ranks. Ids are stable: they are persisted. */
export const PERK_IDS = Object.freeze([
  'fleetfoot',
  'ironhide',
  'deadeye',
  'quickdraw',
  'reflex',
  'overcharge',
] as const);
export type PerkId = (typeof PERK_IDS)[number];

export interface PerkDef {
  readonly id: PerkId;
  readonly name: string;
  readonly description: string;
  /** What one rank does, shown under the node. */
  readonly perRank: string;
}

/** Themes mirrored from the movement / combat numbers they tune. */
export const PERKS: Readonly<Record<PerkId, PerkDef>> = Object.freeze({
  fleetfoot: {
    id: 'fleetfoot',
    name: 'Fleetfoot',
    description: 'Ground acceleration and top speed.',
    perRank: '+8% move speed',
  },
  ironhide: {
    id: 'ironhide',
    name: 'Ironhide',
    description: 'Maximum pilot health.',
    perRank: '+20 max HP',
  },
  deadeye: {
    id: 'deadeye',
    name: 'Deadeye',
    description: 'Damage dealt to targets.',
    perRank: '+10% damage',
  },
  quickdraw: {
    id: 'quickdraw',
    name: 'Quickdraw',
    description: 'Reload and weapon draw time.',
    perRank: '-12% reload',
  },
  reflex: {
    id: 'reflex',
    name: 'Reflex',
    description: 'Recoil climb and crosshair bloom.',
    perRank: '-15% recoil',
  },
  overcharge: {
    id: 'overcharge',
    name: 'Overcharge',
    description: 'Air control and wall-run carry.',
    perRank: '+10% air control',
  },
});

export const PERK_MAX_RANK = 3;

/** Settings the player can change. All present in the Options panel. */
export interface PlayerSettings {
  /** Radians per pointer-lock pixel. Default is the shipped LOOK_SENSITIVITY. */
  readonly sensitivity: number;
  /** Vertical field of view in degrees. Default matches BASE_FOV = 1.28 rad. */
  readonly fov: number;
  /** 0..1. Master gain applied by the HUD audio graph. */
  readonly volume: number;
  /** Screen shake / weapon bob gain. 0 disables, 1 is the shipped amount. */
  readonly shake: number;
  /** Crosshair accent colour as a CSS hex string. */
  readonly crosshair: string;
}

export interface PlayerConfig {
  readonly settings: PlayerSettings;
  /** Rank 0..PERK_MAX_RANK for each perk. */
  readonly ranks: Readonly<Record<PerkId, number>>;
  /** Total XP earned; XP is purely a progression display, never a gameplay input. */
  readonly xp: number;
}

export const SETTINGS_LIMITS = Object.freeze({
  sensitivity: { min: 0.0008, max: 0.006, step: 0.0001 },
  fov: { min: 60, max: 110, step: 1 },
  volume: { min: 0, max: 1, step: 0.05 },
  shake: { min: 0, max: 1, step: 0.25 },
});

export const CROSSHAIR_COLOURS: readonly string[] = Object.freeze([
  '#f0faf5',
  '#ffb02e',
  '#38b6ff',
  '#6ee7a0',
  '#ff5a3c',
]);

export const DEFAULT_SETTINGS: PlayerSettings = Object.freeze({
  sensitivity: 0.0022,
  fov: 73,
  volume: 0.8,
  shake: 1,
  // Shipped reticle colour: the four ticks and centre dot were rgb(240 250 245).
  crosshair: '#f0faf5',
});

export const DEFAULT_RANKS: Readonly<Record<PerkId, number>> = Object.freeze({
  fleetfoot: 0,
  ironhide: 0,
  deadeye: 0,
  quickdraw: 0,
  reflex: 0,
  overcharge: 0,
});

export const DEFAULT_CONFIG: PlayerConfig = Object.freeze({
  settings: DEFAULT_SETTINGS,
  ranks: DEFAULT_RANKS,
  xp: 0,
});

/** XP needed to reach the next level. Level 1 starts at 0. */
export const XP_PER_LEVEL = 300;

export function levelFor(xp: number): number {
  return Math.floor(Math.max(0, xp) / XP_PER_LEVEL) + 1;
}

/** Skill points available: one per level beyond the first. */
export function skillPointsFor(xp: number): number {
  return levelFor(xp) - 1;
}

/** Points already committed. */
export function spentPoints(ranks: Readonly<Record<PerkId, number>>): number {
  return PERK_IDS.reduce((total, id) => total + clampRank(ranks[id]), 0);
}

export function unspentPoints(config: PlayerConfig): number {
  return Math.max(0, skillPointsFor(config.xp) - spentPoints(config.ranks));
}

function clampRank(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(PERK_MAX_RANK, Math.floor(value as number)));
}

/** Effective multipliers applied by the Engine realm. Neat numbers, testable. */
export interface PlayerBonuses {
  readonly moveSpeed: number;
  readonly maxHp: number;
  readonly damage: number;
  readonly reloadRate: number;
  readonly recoilScale: number;
  readonly airControl: number;
}

export function bonusesOf(config: PlayerConfig): PlayerBonuses {
  const r = config.ranks;
  return Object.freeze({
    moveSpeed: 1 + 0.08 * clampRank(r.fleetfoot),
    maxHp: 100 + 20 * clampRank(r.ironhide),
    damage: 1 + 0.1 * clampRank(r.deadeye),
    reloadRate: 1 + 0.12 * clampRank(r.quickdraw),
    recoilScale: 1 - 0.15 * clampRank(r.reflex),
    airControl: 1 + 0.1 * clampRank(r.overcharge),
  });
}

/** Award XP for a kill. Kept here so HUD and realm agree on progression. */
export const XP_PER_KILL = 100;

function clampNumber(value: number | undefined, limit: { min: number; max: number }, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(limit.min, Math.min(limit.max, value));
}

/** Sanitise anything coming from the widget into a legal config. */
export function sanitiseConfig(raw: unknown): PlayerConfig {
  const input = (raw ?? {}) as Partial<PlayerConfig>;
  const s = input.settings ?? DEFAULT_SETTINGS;
  const settings: PlayerSettings = {
    sensitivity: clampNumber(s.sensitivity, SETTINGS_LIMITS.sensitivity, DEFAULT_SETTINGS.sensitivity),
    fov: clampNumber(s.fov, SETTINGS_LIMITS.fov, DEFAULT_SETTINGS.fov),
    volume: clampNumber(s.volume, SETTINGS_LIMITS.volume, DEFAULT_SETTINGS.volume),
    shake: clampNumber(s.shake, SETTINGS_LIMITS.shake, DEFAULT_SETTINGS.shake),
    crosshair: CROSSHAIR_COLOURS.includes(s.crosshair) ? s.crosshair : DEFAULT_SETTINGS.crosshair,
  };
  const ranks = { ...DEFAULT_RANKS };
  const rawRanks = input.ranks ?? DEFAULT_RANKS;
  for (const id of PERK_IDS) ranks[id] = clampRank(rawRanks[id]);
  // Never allow a save that spent more points than the player earned.
  let points = skillPointsFor(Number.isFinite(input.xp) ? (input.xp as number) : 0);
  for (const id of PERK_IDS) {
    const take = Math.min(ranks[id], points);
    ranks[id] = take;
    points -= take;
  }
  return {
    settings,
    ranks,
    xp: Math.max(0, Number.isFinite(input.xp) ? Math.floor(input.xp as number) : 0),
  };
}

/** Spend one point on a perk. Returns the new config, or the old one if illegal. */
export function spendPoint(config: PlayerConfig, id: PerkId): PlayerConfig {
  if (!PERKS[id] || unspentPoints(config) <= 0 || clampRank(config.ranks[id]) >= PERK_MAX_RANK) {
    return config;
  }
  return { ...config, ranks: { ...config.ranks, [id]: clampRank(config.ranks[id]) + 1 } };
}

/** Refund every rank, returning the spent points. */
export function resetPerks(config: PlayerConfig): PlayerConfig {
  return { ...config, ranks: { ...DEFAULT_RANKS } };
}

/** Persisted payload: everything except ephemeral XP is saved. */
export function serialise(config: PlayerConfig): string {
  return JSON.stringify(config);
}

export function deserialise(raw: string | null): PlayerConfig {
  if (!raw) return DEFAULT_CONFIG;
  try {
    return sanitiseConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_CONFIG;
  }
}
