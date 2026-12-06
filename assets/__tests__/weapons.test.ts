import { describe, expect, it } from 'vitest';
import {
  WEAPONS,
  WEAPON_ORDER,
  activeAmmo,
  activeSpec,
  consumeRound,
  createArsenal,
  cycleWeapon,
  isWeaponId,
  nextWeapon,
  refill,
  roundDamage,
  switchWeapon,
} from '../gameplay/weapons.ts';
import { RECOIL_REST, kickRecoil, recoilDegrees } from '../gameplay/recoil.ts';

describe('arsenal', () => {
  it('starts on the primary with both magazines full', () => {
    const arsenal = createArsenal();
    expect(arsenal.active).toBe('car');
    expect(activeAmmo(arsenal)).toBe(30);
    expect(arsenal.ammo.wingman).toBe(6);
    expect(WEAPON_ORDER).toEqual(['car', 'wingman']);
  });

  it("swaps slots and keeps the other gun's magazine untouched", () => {
    let arsenal = createArsenal();
    arsenal = consumeRound(consumeRound(arsenal));
    expect(activeAmmo(arsenal)).toBe(28);

    arsenal = switchWeapon(arsenal);
    expect(arsenal.active).toBe('wingman');
    // The sidearm comes up loaded even though the rifle is down two rounds.
    expect(activeAmmo(arsenal)).toBe(6);
    expect(arsenal.ammo.car).toBe(28);

    arsenal = consumeRound(arsenal);
    expect(activeAmmo(arsenal)).toBe(5);
    expect(arsenal.ammo.car).toBe(28);

    arsenal = switchWeapon(arsenal);
    expect(arsenal.active).toBe('car');
    expect(activeAmmo(arsenal)).toBe(28);
  });

  it('is a no-op when asked to swap into the weapon already in hand', () => {
    const arsenal = createArsenal();
    expect(switchWeapon(arsenal, 'car')).toBe(arsenal);
  });

  it('never spends below zero rounds', () => {
    let arsenal = createArsenal('wingman');
    for (let i = 0; i < 10; i += 1) arsenal = consumeRound(arsenal);
    expect(activeAmmo(arsenal)).toBe(0);
    // The other slot is unaffected by an empty gun.
    expect(arsenal.ammo.car).toBe(30);
  });

  it('refills only the active weapon', () => {
    let arsenal = createArsenal('wingman');
    arsenal = consumeRound(consumeRound(arsenal));
    arsenal = refill(arsenal);
    expect(activeAmmo(arsenal)).toBe(6);
    expect(arsenal.ammo.car).toBe(30);
  });

  it('cycles slots and resolves specs', () => {
    expect(nextWeapon('car')).toBe('wingman');
    expect(nextWeapon('wingman')).toBe('car');
    expect(activeSpec(createArsenal('wingman')).name).toBe('B3 WINGMAN');
    expect(isWeaponId('wingman')).toBe(true);
    expect(isWeaponId('rocket')).toBe(false);
  });

  it('cycles with the wheel sign, wrapping both ways', () => {
    // Two slots today, so either direction lands on the other gun — but the
    // signature has to stay honest for a future third slot.
    expect(cycleWeapon('car', 1)).toBe('wingman');
    expect(cycleWeapon('wingman', 1)).toBe('car');
    expect(cycleWeapon('car', -1)).toBe('wingman');
    expect(cycleWeapon('wingman', -1)).toBe('car');
    // A frame can carry several notches; one swap per frame is deliberate.
    expect(cycleWeapon('car', 3)).toBe('wingman');
    // No direction reads as "next", never as "stay".
    expect(cycleWeapon('car', 0)).toBe('wingman');
  });
});

describe('Titanfall 2 weapon numbers', () => {
  it('matches the reference sheet for both guns', () => {
    const car = WEAPONS.car;
    expect(car.magazine).toBe(30);
    expect(car.fireInterval).toBeCloseTo(60 / 846, 3);
    expect(car.automatic).toBe(true);

    const wingman = WEAPONS.wingman;
    expect(wingman.magazine).toBe(6);
    expect(wingman.fireInterval).toBeCloseTo(60 / 156, 3);
    expect(wingman.automatic).toBe(false);
    expect(wingman.reloadTime).toBeCloseTo(2.1, 2);
  });

  it('deals 55 / 110 at the GM default of 20 and 20 / 30 for the CAR', () => {
    const base = 20;
    expect(roundDamage(WEAPONS.car, base, false)).toBeCloseTo(20, 5);
    expect(roundDamage(WEAPONS.car, base, true)).toBeCloseTo(30, 5);
    expect(roundDamage(WEAPONS.wingman, base, false)).toBeCloseTo(55, 5);
    expect(roundDamage(WEAPONS.wingman, base, true)).toBeCloseTo(110, 5);
  });

  it('keeps the GM panel authoritative: a base of 30 scales both guns', () => {
    expect(roundDamage(WEAPONS.wingman, 30, false)).toBeCloseTo(82.5, 5);
    expect(roundDamage(WEAPONS.car, 30, false)).toBeCloseTo(30, 5);
  });
});

describe('Wingman recoil', () => {
  it('kicks hard once and keeps the cone tiny', () => {
    const after = kickRecoil(RECOIL_REST, 0, WEAPONS.wingman.recoil);
    const [up, side] = recoilDegrees(after);
    // ~1.7 deg up from a single round: about the whole CAR magazine.
    expect(up).toBeGreaterThan(1.5);
    expect(up).toBeLessThan(2);
    expect(side).toBe(0);
    // Pinpoint pistol: well under a degree of bloom.
    expect((after.bloom * 180) / Math.PI).toBeLessThan(0.3);
  });

  it('does not compound: a second round after the recovery delay starts fresh', () => {
    const first = kickRecoil(RECOIL_REST, 0, WEAPONS.wingman.recoil);
    // 0.385 s between rounds is longer than the CAR's, so the burst resets.
    const fresh = { ...RECOIL_REST, shots: 0 };
    const second = kickRecoil(fresh, 0, WEAPONS.wingman.recoil);
    expect(second.up).toBeCloseTo(first.up, 6);
  });
});
