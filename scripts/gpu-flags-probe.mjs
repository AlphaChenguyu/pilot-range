#!/usr/bin/env node
/** Tries flag combinations to restore navigator.gpu in headless Edge/Chromium. */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const combos = [
  { name: 'edge + unsafe-webgpu', channel: 'msedge', args: ['--enable-unsafe-webgpu'] },
  { name: 'edge + unsafe + vulkan', channel: 'msedge', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] },
  { name: 'chromium + unsafe-webgpu', channel: 'chromium', args: ['--enable-unsafe-webgpu'] },
];

for (const c of combos) {
  try {
    const browser = await chromium.launch({ channel: c.channel, headless: true, args: c.args });
    const page = await browser.newPage();
    await page.goto('about:blank');
    const r = await Promise.race([
      page.evaluate(async () => {
        if (!navigator.gpu) return 'no navigator.gpu';
        const a = await navigator.gpu.requestAdapter();
        return a ? 'ADAPTER OK' : 'adapter null';
      }),
      new Promise((res) => setTimeout(() => res('TIMED OUT'), 5000)),
    ]);
    console.log(`${c.name}: ${r}`);
    await browser.close();
  } catch (e) {
    console.log(`${c.name}: launch failed: ${String(e.message).slice(0, 80)}`);
  }
}
