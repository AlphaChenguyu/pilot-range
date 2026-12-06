import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { sceneEntity, worldResolveSceneEntity } from '@forgeax/engine/scene';

export interface FpsScene {
  readonly root: EntityHandle;
}

declare module '@forgeax/engine/plugin' {
  interface EngineContextServices {
    fpsScene: FpsScene;
  }
}

export type SceneKey =
  | 'camera'
  | 'player'
  | 'gun'
  | 'gun-car-smg'
  | 'gun-wingman'
  | 'muzzle'
  | 'muzzle-wingman'
  | 'impact'
  | 'frag'
  | 'frag-1'
  | 'boom'
  | 'tracer-0'
  | 'tracer-1'
  | 'tracer-2'
  | 'tracer-3'
  | 'sun'
  | 'skylight'
  | 'sky-background';

const SOURCE_KEY = 'scene/range' as const;

/** Resolve an instance-relative authored binding without consulting display names. */
export function resolveSceneEntity(world: World, scene: FpsScene, key: SceneKey): EntityHandle {
  return resolveSceneKey(world, scene, key);
}

/**
 * Resolve any authored entity key. Used for the dummy rigs, whose keys are
 * derived from the spawn table (`dummy-a-root`, `dummy-a-muzzle`, ...).
 */
export function resolveSceneKey(world: World, scene: FpsScene, key: string): EntityHandle {
  const resolved = worldResolveSceneEntity(world, scene.root, sceneEntity(SOURCE_KEY, key));
  if (!resolved.ok) throw resolved.error;
  return resolved.value;
}
