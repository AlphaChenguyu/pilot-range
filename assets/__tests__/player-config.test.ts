import { describe, expect, it } from 'vitest';
import {
  CROSSHAIR_COLOURS,
  DEFAULT_CONFIG,
  PERK_IDS,
  PERK_MAX_RANK,
  XP_PER_KILL,
  XP_PER_LEVEL,
  bonusesOf,
  deserialise,
  levelFor,
  resetPerks,
  sanitiseConfig,
  serialise,
  skillPointsFor,
  spendPoint,
  unspentPoints,
} from '../gameplay/player-config.ts';

describe('shipped defaults are the untouched game', () => {
  it('matches the current sensitivity / FOV / volume', () => {
    expect(DEFAULT_CONFIG.settings.sensitivity).toBe(0.0022);
    expect(DEFAULT_CONFIG.settings.fov).toBe(73);
    expect(DEFAULT_CONFIG.settings.volume).toBe(0.8);
  });

  it('has no perks and no bonuses', () => {
    for (const id of PERK_IDS) expect(DEFAULT_CONFIG.ranks[id]).toBe(0);
    const b = bonusesOf(DEFAULT_CONFIG);
    expect(b.moveSpeed).toBe(1);
    expect(b.maxHp).toBe(100);
    expect(b.damage).toBe(1);
    expect(b.reloadRate).toBe(1);
    expect(b.recoilScale).toBe(1);
    expect(b.airControl).toBe(1);
  });
});

describe('progression and points', () => {
  it('grants one point per level', () => {
    expect(levelFor(0)).toBe(1);
    expect(skillPointsFor(0)).toBe(0);
    expect(levelFor(XP_PER_LEVEL)).toBe(2);
    expect(skillPointsFor(XP_PER_LEVEL * 3)).toBe(3);
  });

  it('only spends what the player earned', () => {
    const broke = { ...DEFAULT_CONFIG, xp: 0 };
    expect(spendPoint(broke, 'deadeye')).toBe(broke);
    const rich = { ...DEFAULT_CONFIG, xp: XP_PER_LEVEL };
    const spent = spendPoint(rich, 'deadeye');
    expect(spent.ranks.deadeye).toBe(1);
    expect(unspentPoints(spent)).toBe(0);
    expect(spendPoint(spent, 'fleetfoot')).toBe(spent);
  });

  it('respects the rank cap and refunds everything', () => {
    let config = { ...DEFAULT_CONFIG, xp: XP_PER_LEVEL * 10 };
    for (let i = 0; i < PERK_MAX_RANK + 2; i += 1) config = spendPoint(config, 'ironhide');
    expect(config.ranks.ironhide).toBe(PERK_MAX_RANK);
    expect(bonusesOf(config).maxHp).toBe(100 + 20 * PERK_MAX_RANK);
    const reset = resetPerks(config);
    expect(reset.ranks.ironhide).toBe(0);
    expect(unspentPoints(reset)).toBe(10);
  });

  it('awards XP on kills through the shared constant', () => {
    expect(XP_PER_KILL).toBe(100);
    expect(levelFor(XP_PER_KILL * 3)).toBe(2);
  });
});

describe('sanitising widget input', () => {
  it('falls back to defaults for junk', () => {
    expect(sanitiseConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(sanitiseConfig({ settings: { fov: Number.NaN } }).settings.fov).toBe(73);
  });

  it('clamps settings to their limits', () => {
    const cfg = sanitiseConfig({
      settings: { sensitivity: 99, fov: -5, volume: 4, shake: -1, crosshair: 'javascript:alert(1)' },
    });
    expect(cfg.settings.sensitivity).toBe(0.006);
    expect(cfg.settings.fov).toBe(60);
    expect(cfg.settings.volume).toBe(1);
    expect(cfg.settings.shake).toBe(0);
    expect(cfg.settings.crosshair).toBe(DEFAULT_CONFIG.settings.crosshair);
    expect(CROSSHAIR_COLOURS).toContain(cfg.settings.crosshair);
  });

  it('trims ranks that exceed earned points', () => {
    const cfg = sanitiseConfig({ xp: XP_PER_LEVEL, ranks: { deadeye: 3, reflex: 3 } });
    expect(cfg.ranks.deadeye).toBe(1);
    expect(cfg.ranks.reflex).toBe(0);
    expect(unspentPoints(cfg)).toBe(0);
  });

  it('round-trips through storage and shrugs off corrupt JSON', () => {
    const cfg = spendPoint({ ...DEFAULT_CONFIG, xp: XP_PER_LEVEL * 2 }, 'fleetfoot');
    expect(deserialise(serialise(cfg))).toEqual(cfg);
    expect(deserialise('{oops')).toEqual(DEFAULT_CONFIG);
  });
});
