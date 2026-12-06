/**
 * Proves the two inlined reload samples actually decode in a browser
 * AudioContext, and reports their durations. Cannot judge timbre — only that
 * the bytes are a valid MPEG stream the game can play.
 */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(process.cwd().replace(/\\/g, '/') + '/x.mjs');
const { chromium } = require('playwright');

const source = await readFile('assets/hud-sfx.ts', 'utf8');
const grab = (name) => {
  const match = new RegExp(`${name} = 'data:audio/mpeg;base64,([^']+)'`).exec(source);
  if (!match) throw new Error(`missing ${name}`);
  return match[1];
};
const payloads = { reload: grab('RELOAD_OUT_MP3'), reloaddone: grab('RELOAD_IN_MP3') };

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
await page.goto('about:blank');

const result = await page.evaluate(async (data) => {
  const out = {};
  const ctx = new AudioContext();
  for (const [name, base64] of Object.entries(data)) {
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      out[name] = {
        ok: true,
        seconds: Number(buffer.duration.toFixed(3)),
        channels: buffer.numberOfChannels,
        sampleRate: buffer.sampleRate,
      };
    } catch (error) {
      out[name] = { ok: false, error: String(error).slice(0, 160) };
    }
  }
  await ctx.close();
  return out;
}, payloads);

console.log(JSON.stringify(result, null, 2));
await browser.close();
