import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import { PACKAGE_IDS } from './shared/asset-refs.ts';

export default definePack({
  // 0.5.0 source-only bootstrap must discover this pack's plugins without
  // a cooked read; without this flag the build reports missingPlugin for the
  // pack's own GUID.
  plugins: true,
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.gameplay,
  name: 'Pilot Range / Gameplay',
  build: () =>
    ok({
      'plugin/gameplay': {
        kind: 'plugin',
        module: { specifier: './gameplay/gameplay.ts', export: 'fpsPilot' },
      },
    }),
});
