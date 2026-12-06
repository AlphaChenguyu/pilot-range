#!/usr/bin/env node
/** Checks WebGPU/WebGL availability inside headless Edge on this machine. */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
await page.goto('about:blank');

const gpu = await Promise.race([
  page.evaluate(async () => {
    if (!navigator.gpu) return 'no navigator.gpu';
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return 'requestAdapter -> null';
    const info = adapter.info ?? {};
    return `adapter ok: vendor=${info.vendor} arch=${info.architecture} desc=${info.description}`;
  }),
  new Promise((r) => setTimeout(() => r('requestAdapter TIMED OUT (5s)'), 5000)),
]);
console.log('webgpu:', gpu);

const gl = await page.evaluate(() => {
  const c = document.createElement('canvas');
  const g = c.getContext('webgl2');
  return g ? `webgl2 ok: ${g.getParameter(g.VERSION)}` : 'webgl2 null';
});
console.log(gl);
await browser.close();
