import { definePack } from '@forgeax/engine/pack/source';
import type { EquirectAsset } from '@forgeax/engine/types';
import { ok } from '@forgeax/engine/types';
import { PACKAGE_IDS } from './shared/asset-refs.ts';

const WIDTH = 128;
const HEIGHT = 64;

/** Overcast training-range sky: flat horizon band, cool zenith, warm ground bounce. */
function overcastSky(): EquirectAsset {
  const pixels = new Float32Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    const v = (y + 0.5) / HEIGHT;
    const up = Math.max(0, 1 - v * 2);
    const down = Math.max(0, v * 2 - 1);
    const horizon = Math.exp(-Math.abs(v - 0.5) * 18);
    for (let x = 0; x < WIDTH; x += 1) {
      const rgb = [
        0.055 + 0.11 * up + 0.22 * horizon - 0.03 * down,
        0.075 + 0.15 * up + 0.26 * horizon - 0.02 * down,
        0.115 + 0.26 * up + 0.30 * horizon + 0.01 * down,
      ];
      pixels.set([rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0, 1], (y * WIDTH + x) * 4);
    }
  }
  return {
    kind: 'equirect',
    width: WIDTH,
    height: HEIGHT,
    format: 'rgba32float',
    data: new Uint8Array(pixels.buffer),
    colorSpace: 'linear',
  };
}

export default definePack({
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.environment,
  name: 'Pilot Range / Environment',
  build: () => ok({ 'environment/overcast': overcastSky() }),
});
