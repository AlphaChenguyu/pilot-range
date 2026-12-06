/**
 * Presentation-realm SFX. Titanfall-flavoured pilot feedback, synthesised with
 * WebAudio so the whitebox build needs no audio assets: the shot crack, jump and
 * double-jump thrusters, the wall-run scrape, wall kick and landing thud.
 *
 * Everything is created lazily on the first user gesture (browsers require one)
 * and torn down with the HUD instance.
 */

import { RELOAD_BODY_MP3, RELOAD_IN_MP3, RELOAD_OUT_MP3 } from './hud-sfx.ts';
import { WINGMAN_FIRE_WAV } from './hud/wingman-sfx.ts';
import { BOOM_MP3 } from './hud/boom-sfx.ts';

export type SfxName =
  | 'fire'
  /** Wingman: the recorded Titanfall 2 first-person shot, not the synth. */
  | 'wingmanfire'
  | 'jump'
  | 'doublejump'
  | 'wallattach'
  | 'wallkick'
  | 'land'
  | 'reload'
  | 'reloaddone'
  /** Weapon swap: a short mechanical clack as the next gun comes up. */
  | 'swap'
  /** Bullet landed on a dummy (short, dry tick). */
  | 'hit'
  /** Headshot: the same tick, an octave up and brighter. */
  | 'headshot'
  /** A dummy shoots back. */
  | 'enemyfire'
  /** The pilot takes damage. */
  | 'hurt'
  /** Stim tactical: a short rising whoosh as the boost kicks in. */
  | 'stim'
  /** Frag grenade: the pin / throw flick. */
  | 'frag'
  /** Frag detonation: a low body thump over a noise crack. */
  | 'boom';

/** Decode a base64 data URI into raw bytes without touching the network. */
function dataUriToBytes(uri: string): ArrayBuffer {
  const comma = uri.indexOf(',');
  const base64 = comma >= 0 ? uri.slice(comma + 1) : uri;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export interface Sfx {
  readonly play: (name: SfxName, options?: SfxOptions) => void;
  readonly resume: () => void;
  /** Master gain, 0..1. 0.8 (the shipped default) keeps the authored 0.28. */
  readonly setVolume: (value: number) => void;
  readonly dispose: () => void;
}

export interface SfxOptions {
  /** Stereo position: -1 hard left … +1 hard right. Omitted keeps it centred. */
  readonly pan?: number;
  /** Extra gain multiplier (distance falloff), clamped to 0..2. */
  readonly gain?: number;
}

export function createSfx(view: Window | null | undefined): Sfx {
  const Ctor =
    (view as unknown as { AudioContext?: typeof AudioContext } | null | undefined)?.AudioContext ??
    (typeof AudioContext === 'undefined' ? undefined : AudioContext);
  if (!Ctor) {
    return { play: () => {}, resume: () => {}, setVolume: () => {}, dispose: () => {} };
  }
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  /** Multiplier on the authored 0.35 bus. 0.8/0.8 = 1 = shipped loudness. */
  let volume = 0.8;
  /**
   * Per-call destination. Spatially placed sounds (enemy fire) route through a
   * temporary gain + panner, so panning one shot never moves the player's own
   * rifle or the movement SFX.
   */
  let output: AudioNode | null = null;
  let noise: AudioBuffer | null = null;
  let disposed = false;
  /** Decoded real samples, keyed by the event they replace. */
  const samples: {
    reload?: AudioBuffer;
    reloadbody?: AudioBuffer;
    reloaddone?: AudioBuffer;
    wingmanfire?: AudioBuffer;
    boom?: AudioBuffer;
  } = {};
  let decoding = false;

  const decodeSamples = async (ctx: AudioContext): Promise<void> => {
    if (decoding) return;
    decoding = true;
    const jobs: [keyof typeof samples, string][] = [
      ['reload', RELOAD_OUT_MP3],
      ['reloadbody', RELOAD_BODY_MP3],
      ['reloaddone', RELOAD_IN_MP3],
      ['wingmanfire', WINGMAN_FIRE_WAV],
      ['boom', BOOM_MP3],
    ];
    for (const [key, uri] of jobs) {
      try {
        const buffer = await ctx.decodeAudioData(dataUriToBytes(uri));
        if (!disposed) samples[key] = buffer;
      } catch {
        // Keep the synthesised fallback for this event.
      }
    }
  };

  const playSample = (
    ctx: AudioContext,
    key: keyof typeof samples,
    gainValue: number,
    delay = 0,
  ): boolean => {
    const buffer = samples[key];
    if (buffer === undefined) return false;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    source.connect(gain);
    gain.connect(out());
    source.start(ctx.currentTime + delay);
    return true;
  };

  const ensure = (): AudioContext | null => {
    if (disposed) return null;
    if (context !== null) return context;
    const created = new Ctor();
    const gain = created.createGain();
    gain.gain.value = 0.35 * (volume / 0.8);
    gain.connect(created.destination);
    const frames = Math.floor(created.sampleRate * 0.6);
    const buffer = created.createBuffer(1, frames, created.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
    context = created;
    master = gain;
    noise = buffer;
    void decodeSamples(created);
    return created;
  };

  /** Where the note being built right now should land. */
  const out = (): AudioNode => output ?? master!;

  /**
   * Optional per-shot bus: a gain for distance falloff and a stereo panner for
   * direction. Returns null when the caller did not ask for either, so the
   * common case stays a direct connection to the master gain.
   */
  const busFor = (ctx: AudioContext, options: SfxOptions | undefined): AudioNode | null => {
    if (options === undefined) return null;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(2, options.gain ?? 1));
    if (options.pan !== undefined && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, options.pan));
      gain.connect(panner);
      panner.connect(master!);
    } else {
      gain.connect(master!);
    }
    return gain;
  };

  const noiseSource = (ctx: AudioContext, duration: number, playbackRate = 1): AudioBufferSourceNode => {
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.playbackRate.value = playbackRate;
    source.loop = true;
    source.start(ctx.currentTime);
    source.stop(ctx.currentTime + duration);
    return source;
  };

  const envelope = (ctx: AudioContext, peak: number, attack: number, decay: number): GainNode => {
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + attack + decay);
    return gain;
  };

  const tone = (
    ctx: AudioContext,
    type: OscillatorType,
    from: number,
    to: number,
    duration: number,
    peak: number,
  ) => {
    const osc = ctx.createOscillator();
    osc.type = type;
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), now + duration);
    const gain = envelope(ctx, peak, 0.006, duration);
    osc.connect(gain);
    gain.connect(out());
    osc.start(now);
    osc.stop(now + duration + 0.02);
  };

  const burst = (
    ctx: AudioContext,
    duration: number,
    peak: number,
    frequency: number,
    q: number,
    playbackRate = 1,
  ) => {
    const source = noiseSource(ctx, duration, playbackRate);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = envelope(ctx, peak, 0.004, duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(out());
  };

  /**
   * A soft airy whoosh: white noise through a low-pass that sweeps downward,
   * like a quick breath or cloth movement. No tonal oscillator, so it reads
   * as body movement rather than an 8-bit blip.
   */
  const whoosh = (
    ctx: AudioContext,
    duration: number,
    peak: number,
    fromHz: number,
    toHz: number,
    playbackRate = 1,
  ) => {
    const source = noiseSource(ctx, duration, playbackRate);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.8;
    const now = ctx.currentTime;
    filter.frequency.setValueAtTime(fromHz, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, toHz), now + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + duration * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(out());
  };

  /** A very quiet low body underneath a whoosh, felt more than heard. */
  const thump = (ctx: AudioContext, duration: number, peak: number, from: number, to: number) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), now + duration);
    const gain = envelope(ctx, peak, 0.008, duration);
    osc.connect(gain);
    gain.connect(out());
    osc.start(now);
    osc.stop(now + duration + 0.02);
  };

  const play = (name: SfxName, options?: SfxOptions) => {
    const ctx = ensure();
    if (ctx === null) return;
    if (ctx.state === 'suspended') void ctx.resume();
    output = busFor(ctx, options);
    switch (name) {
      case 'wingmanfire':
        // Recorded sample (Titanfall 2 3P fire + distance tail). It is peak
        // normalised, so it sits well above the synth bursts — trim it back to
        // keep the two guns at a similar perceived loudness.
        if (playSample(ctx, 'wingmanfire', 0.5)) break;
        // Fallback (decode pending or failed): a heavier, slower-handed pop
        // than the rifle — one deep body, one bright crack, a short tail.
        burst(ctx, 0.055, 0.85, 1100, 0.55);
        burst(ctx, 0.09, 0.45, 320, 0.9, 0.8);
        tone(ctx, 'square', 130, 48, 0.1, 0.32);
        break;
      case 'fire':
        burst(ctx, 0.09, 0.9, 1600, 0.7);
        burst(ctx, 0.05, 0.5, 420, 1.2, 1.4);
        tone(ctx, 'square', 180, 60, 0.07, 0.25);
        break;
      case 'jump':
        // Soft push-off: an airy whoosh with a low body under it. Deliberately
        // not a tonal blip — a pilot's jump should sound like movement.
        whoosh(ctx, 0.16, 0.22, 1800, 320);
        thump(ctx, 0.09, 0.14, 170, 90);
        break;
      case 'doublejump':
        // Second jump reads brighter and slightly longer (thruster-like) but
        // still noise-based, never a sawtooth.
        whoosh(ctx, 0.22, 0.26, 2600, 420, 1.15);
        thump(ctx, 0.1, 0.12, 220, 110);
        break;
      case 'wallattach':
        burst(ctx, 0.18, 0.22, 520, 0.6, 0.8);
        break;
      case 'wallkick':
        burst(ctx, 0.14, 0.5, 1100, 0.9);
        tone(ctx, 'sawtooth', 320, 90, 0.16, 0.22);
        break;
      case 'land':
        tone(ctx, 'sine', 120, 45, 0.16, 0.4);
        burst(ctx, 0.08, 0.2, 300, 1.1, 0.7);
        break;
      case 'swap':
        // Two dry clicks, no tone: a sling swivel and a receiver latch.
        burst(ctx, 0.045, 0.35, 2600, 1.4);
        burst(ctx, 0.05, 0.22, 900, 1.0, 0.85);
        break;
      case 'reload':
        // Real sample: the magazine catch lets go, then the mag body slides
        // free a beat later.
        if (playSample(ctx, 'reload', 0.9)) {
          playSample(ctx, 'reloadbody', 0.45, 0.14);
          break;
        }
        // Fallback: a dry two-stage mechanical click.
        burst(ctx, 0.05, 0.28, 900, 2.4);
        tone(ctx, 'square', 180, 140, 0.04, 0.1);
        break;
      case 'reloaddone':
        // Real sample: the action is racked and the bolt slams home.
        if (playSample(ctx, 'reloaddone', 0.8)) break;
        // Fallback: sharper, slightly higher than the release.
        burst(ctx, 0.045, 0.32, 1500, 2.8);
        tone(ctx, 'square', 260, 180, 0.05, 0.12);
        break;
      case 'hit':
        // Hitmarker: a dry click, no pitch, so it never masks the shot.
        burst(ctx, 0.03, 0.34, 2400, 3.2);
        tone(ctx, 'sine', 1150, 900, 0.03, 0.1);
        break;
      case 'headshot':
        // Headshot reads brighter and a touch longer: the classic "tink".
        burst(ctx, 0.04, 0.4, 3400, 3.6);
        tone(ctx, 'triangle', 1850, 1350, 0.06, 0.14);
        break;
      case 'enemyfire':
        // Incoming round, built to share nothing with the player's rifle:
        // the player's shot owns the low square punch, so an enemy shot is a
        // bright supersonic snap over a thin, downward "pyew" tail. Panned and
        // distance-attenuated by the caller, it reads as *that* dummy firing.
        burst(ctx, 0.028, 0.5, 3400, 7, 1.25);
        burst(ctx, 0.075, 0.22, 520, 1.1, 0.95);
        tone(ctx, 'sine', 330, 95, 0.19, 0.13);
        break;
      case 'hurt':
        // Body hit: a dull impact under a short noise slap.
        tone(ctx, 'sine', 95, 42, 0.2, 0.42);
        burst(ctx, 0.11, 0.24, 520, 0.8, 0.7);
        break;
      case 'stim':
        // Stim kick-in: a quick rising sweep, nothing like a weapon sound.
        tone(ctx, 'sine', 220, 660, 0.22, 0.18);
        break;
      case 'frag':
        // Arm (pin pull): a short metallic click plus a small whoosh. Plays
        // when G goes down; the throw itself is silent until the boom.
        tone(ctx, 'square', 420, 260, 0.04, 0.12);
        burst(ctx, 0.08, 0.14, 900, 1.4, 0.5);
        break;
      case 'boom':
        // Real sample: Mixkit "Bomb explosion in battle". Trimmed playback is
        // not needed — the sample carries its own decay tail.
        if (playSample(ctx, 'boom', 0.85)) break;
        // Fallback (decode pending or failed): layered synth blast.
        burst(ctx, 0.06, 0.6, 2200, 0.9);
        whoosh(ctx, 0.7, 0.9, 700, 60);
        thump(ctx, 0.55, 0.7, 95, 24);
        whoosh(ctx, 1.7, 0.3, 220, 45);
        break;
    }
    // The bus belongs to this one shot; the next call decides its own.
    output = null;
  };

  const resume = () => {
    const ctx = ensure();
    if (ctx !== null && ctx.state === 'suspended') void ctx.resume();
  };

  const setVolume = (value: number) => {
    volume = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0.8));
    if (master !== null) master.gain.value = 0.35 * (volume / 0.8);
  };

  return {
    play,
    resume,
    setVolume,
    dispose: () => {
      disposed = true;
      void context?.close().catch(() => undefined);
      context = null;
      master = null;
      noise = null;
    },
  };
}
