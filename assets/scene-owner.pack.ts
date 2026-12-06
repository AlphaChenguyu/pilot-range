import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
// Include the asset service vocabulary without adding a runtime import.
import type {} from '@forgeax/engine/assets-runtime';
import { worldDespawnScene } from '@forgeax/engine/scene';
import type { Plugin } from '@forgeax/engine/plugin';
import { assetGuid, guidText, PACKAGE_IDS } from './shared/asset-refs.ts';
import type {} from './gameplay/scene-refs.ts';

/** Instantiates the whitebox range and publishes it as the `fpsScene` service. */
export const sceneOwner: Plugin.Object<{ readonly scene: string }> = {
  name: 'pilot-range/world',
  // `physics` is not used directly, but the scene payload instantiates
  // RigidBody/Collider components: the fiber must stay PENDING until the
  // physics plugin has registered that vocabulary, otherwise a fast scene
  // load validates against a world that does not know `RigidBody` yet
  // (asset-package-invalid: unknown component) and startup cascades down.
  inject: ['world', 'assets', 'physics'],
  async apply(ctx, config) {
    const assets = ctx.assets;
    if (!assets) throw new Error('scene requires the asset service');
    // ctx.effect MUST be registered before the first await: mounting the HUD
    // makes the host reload plugin fibers, and by the time an awaited load
    // resumes, the context may already be inactive. Registering the effect
    // there throws `INACTIVE_EFFECT` (or, if swallowed, leaves the scene
    // unprovided and startup deadlocks). Awaiting *inside* the generator is
    // safe — that is the same pattern game.pack.ts uses for its children.
    await ctx.effect(async function* () {
      // 0.5.0 owns the handle identity itself: `load(guid, kind)` returns the
      // handle and `release` retires it. The pre-0.5 path (`loadByGuid` +
      // `world.allocSharedRef`) is gone — keeping a shared ref next to a
      // registry-owned handle would leak the ref on every reload.
      const loaded = await assets.load(config.scene, 'scene');
      if (!loaded.ok) throw loaded.error;
      const handle = loaded.value;
      yield () => {
        assets.release(handle);
      };
      const root = assets.instantiate(handle, ctx.world).unwrap();
      yield () => worldDespawnScene(ctx.world, root).unwrap();
      yield ctx.provide('fpsScene', { root });
    }, 'pilot-range/world');
  },
};


export default definePack({
  // 0.5.0 source-only bootstrap must discover this pack's plugins without
  // a cooked read; without this flag the build reports missingPlugin for the
  // pack's own GUID.
  plugins: true,
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.owner,
  build: () => ok({
    'plugin/scene': {
      kind: 'plugin',
      module: { specifier: './scene-owner.pack.ts', export: 'sceneOwner' },
      config: { scene: { $asset: guidText(assetGuid(PACKAGE_IDS.scene, 'scene/range')) } },
    },
  }),
});

