import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import { mountPluginAsset, type Plugin } from '@forgeax/engine/plugin';
import { assetGuid, guidText, PACKAGE_IDS } from './shared/asset-refs.ts';

/**
 * Engine assembly root. Children are mounted sequentially and each one is
 * awaited to ACTIVE, which is what makes the ordering contractual:
 * physics (component vocabulary) -> world (scene instance) -> gameplay.
 */
export const game: Plugin.Object<{ readonly children: readonly string[] }> = {
  name: 'pilot-range/game',
  inject: ['assets', 'pluginPrograms'],
  async apply(ctx, config) {
    await ctx.effect(async function* () {
      for (const guid of config.children) {
        const result = await mountPluginAsset(ctx, guid);
        if (!result.ok) throw result.error;
        yield result.value.dispose;
      }
    }, 'pilot-range/game');
  },
};

export default definePack({
  // 0.5.0 source-only bootstrap must discover this pack's plugins without
  // a cooked read; without this flag the build reports missingPlugin for the
  // pack's own GUID.
  plugins: true,
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.engine,
  build: () => ok({
    'plugin/engine': {
      kind: 'plugin',
      module: { specifier: './game.pack.ts', export: 'game' },
      config: {
        children: [
          { $asset: guidText(assetGuid(PACKAGE_IDS.physics, 'plugin/physics')) },
          { $asset: guidText(assetGuid(PACKAGE_IDS.owner, 'plugin/scene')) },
          { $asset: guidText(assetGuid(PACKAGE_IDS.gameplay, 'plugin/gameplay')) },
        ],
      },
    },
  }),
});
