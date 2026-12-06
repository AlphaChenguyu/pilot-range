import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePackageId } from '@forgeax/engine/pack/source';
import type { PackageId } from '@forgeax/engine/pack/source';
import type { AssetGuid as AssetGuidType } from '@forgeax/engine/types';

export function guidText(value: AssetGuidType): string {
  return AssetGuid.format(value);
}

export function assetGuid(packageId: PackageId, sourceKey: string): AssetGuidType {
  return AssetGuid.derive(packageId, sourceKey);
}

export const PACKAGE_IDS = Object.freeze({
  owner: definePackageId('019fb7ce-1100-7000-8000-000000000000'),
  environment: definePackageId('019fb7ce-5100-7000-8000-000000000000'),
  materials: definePackageId('019fb7ce-5200-7000-8000-000000000000'),
  geometry: definePackageId('019fb7ce-5300-7000-8000-000000000000'),
  scene: definePackageId('019fb7ce-5400-7000-8000-000000000000'),
  gameplay: definePackageId('019fb7ce-5500-7000-8000-000000000000'),
  physics: definePackageId('019fb7ce-5600-7000-8000-000000000000'),
  engine: definePackageId('019fb7ce-5700-7000-8000-000000000000'),
  ui: definePackageId('019fb7ce-5800-7000-8000-000000000000'),
});

/** Sun direction stored on DirectionalLight: outgoing from the sun toward the scene. */
export const SUN_OUTGOING_DIRECTION = [-0.36, -0.88, -0.31] as const;
