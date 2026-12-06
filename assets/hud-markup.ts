/**
 * HUD markup and styles as plain strings.
 *
 * The HUD is mounted by the presentation-realm plugin directly into the Engine
 * Host `uiRoot` (a shadow root), so it needs no UiAsset, no asset decoder and no
 * cross-domain reload coordination: the markup ships with the plugin bundle.
 */
import { CAR_ICON_DATA_URL } from './hud/car-icon.ts';
import { WINGMAN_ICON_DATA_URL } from './hud/wingman-icon.ts';
import { STIM_ICON_DATA_URL } from './hud/stim-icon.ts';
import { FRAG_ICON_DATA_URL } from './hud/frag-icon.ts';
import { CORE_ICON_DATA_URL } from './hud/core-icon.ts';

/**
 * Ammo-bar sprites per weapon slot. Both are keyed data URLs generated from the
 * reference sheets, so the bar can swap guns without an asset fetch.
 */
export const WEAPON_ICONS = {
  car: CAR_ICON_DATA_URL,
  wingman: WINGMAN_ICON_DATA_URL,
} as const;

export const WEAPON_LABELS = {
  car: 'CAR SMG',
  wingman: 'WINGMAN',
} as const;

export const HUD_CSS = `
.hud {
  --forgeax-hud-fg: #e9eef5;
  --forgeax-hud-dim: rgb(233 238 245 / 55%);
  --forgeax-hud-accent: #ffb02e;
  --forgeax-hud-danger: #ff5a3c;
  position: absolute;
  inset: 0;
  pointer-events: none;
  user-select: none;
  font-family: "Bahnschrift", "Segoe UI", system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  color: var(--forgeax-hud-fg);
}

/* Machine-readable state that headless probes read out of the shadow root.
   Never visible: the numbers are meaningless to a player, but parsing them
   beats trying to measure a recoil curve from screenshots. */
.probe-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.crosshair {
  position: absolute;
  left: 50%;
  top: 50%;
  /* The gap is the bloom cone: the realm publishes the current cone and the
     spans (anchored to the box edges) open up with it, so a growing spread is
     something you see rather than a mystery miss. The transition smooths the
     12 Hz HUD stream into a sweep. */
  width: calc(26px + var(--ch-spread, 0px) * 2);
  height: calc(26px + var(--ch-spread, 0px) * 2);
  transform: translate(-50%, -50%);
  transition: width 80ms linear, height 80ms linear;
}

.crosshair > span {
  position: absolute;
  background: rgb(240 250 245 / 88%);
  box-shadow: 0 0 2px rgb(0 0 0 / 70%);
}

.ch-up,
.ch-down {
  left: 50%;
  width: 1.5px;
  height: 7px;
  margin-left: -0.75px;
}

.ch-up { top: 0; }
.ch-down { bottom: 0; }

.ch-left,
.ch-right {
  top: 50%;
  height: 1.5px;
  width: 7px;
  margin-top: -0.75px;
}

.ch-left { left: 0; }
.ch-right { right: 0; }

.ch-hit {
  left: 50%;
  top: 50%;
  width: 4px;
  height: 4px;
  margin: -2px 0 0 -2px;
  border-radius: 50%;
  background: var(--forgeax-hud-accent);
  opacity: 0;
  transition: opacity 80ms linear;
}

.ch-hit.on { opacity: 1; }

/* Headshot: the same dot, larger and amber, so the kill feedback is legible
   without a kill feed. */
.ch-hit.head {
  width: 9px;
  height: 9px;
  margin: -4.5px 0 0 -4.5px;
  background: var(--forgeax-hud-accent);
  box-shadow: 0 0 6px rgb(255 176 46 / 85%);
}

/* ---- per-weapon reticles ------------------------------------------------ */
/* Both reticles live in the same box, so the --ch-spread gap (the bloom cone in
   pixels) opens whichever one is on screen. The CAR keeps the four-tick cross:
   it is a spray weapon, and ticks read a growing cone better than any ring.
   The Wingman fires one hard shot with almost no bloom, so it gets an optic —
   a ring with a centre dot. A precision weapon should look like a sight. */
.crosshair .ch-up,
.crosshair .ch-down,
.crosshair .ch-left,
.crosshair .ch-right {
  transition: opacity 120ms linear;
}

.crosshair .ch-ring,
.crosshair .ch-dot {
  opacity: 0;
  transition: opacity 120ms linear;
}

/* The ring paints its own border; the inherited white fill would flood the
   circle. The dot keeps the inherited fill. */
.crosshair .ch-ring { background: transparent; }

.ch-dot {
  left: 50%;
  top: 50%;
  width: 2px;
  height: 2px;
  margin: -1px 0 0 -1px;
  border-radius: 50%;
  box-shadow: 0 0 2px rgb(0 0 0 / 70%);
}

.crosshair[data-weapon='wingman'] .ch-up,
.crosshair[data-weapon='wingman'] .ch-down,
.crosshair[data-weapon='wingman'] .ch-left,
.crosshair[data-weapon='wingman'] .ch-right {
  opacity: 0;
}

.crosshair[data-weapon='wingman'] .ch-ring {
  inset: 0;
  opacity: 1;
  border: 1.5px solid rgb(240 250 245 / 78%);
  border-radius: 50%;
  box-shadow: 0 0 3px rgb(0 0 0 / 60%), inset 0 0 3px rgb(0 0 0 / 45%);
}

.crosshair[data-weapon='wingman'] .ch-dot { opacity: 1; }

/* ---- minimap (top-left) ---------------------------------------------------
   Pilot-local radar: gameplay projects the enemies into "metres right /
   metres ahead" of the pilot, so the canvas only scales and clamps. The map
   rotates with the pilot (the wedge always points up), which is how the TTF2
   radar reads while you are wall-running. */
.minimap {
  position: absolute;
  left: 28px;
  top: 24px;
  width: 176px;
  height: 176px;
  background: linear-gradient(180deg, rgb(19 28 48 / 78%), rgb(6 10 16 / 88%));
  box-shadow: inset 0 0 0 1px var(--kit-line);
  clip-path: polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px);
}

.minimap canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

/* ---- pilot loadout cluster (bottom-left) ----------------------------------
   TTF2 pilot corner: core charge, tactical, ordnance and both weapon slots
   stacked over the big ammo count. Replaces the health card and the old
   bottom-right ammo strip in one move. */
/* One bottom-anchored row, TTF2 style: the big core tile sits far left, the
   smaller tiles and the weapon box follow to the right, everything sharing
   the same baseline so the row reads as a single instrument strip. */
.cluster {
  position: absolute;
  left: 28px;
  bottom: 34px;
  display: flex;
  flex-direction: row;
  align-items: flex-end;
  gap: 10px;
}

.ability {
  position: relative;
  width: 84px;
  height: 84px;
  padding-bottom: 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  background: linear-gradient(180deg, var(--kit-panel-2), var(--kit-panel));
  box-shadow: inset 0 0 0 1px var(--kit-line);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
}

.ability .ab-art {
  position: absolute;
  inset: 6px;
  width: calc(100% - 12px);
  height: calc(100% - 12px);
  object-fit: contain;
  /* Cut-out glyph over the panel: a soft dark shadow keeps it readable when
     the scene behind the HUD is bright. */
  filter: brightness(1.12) drop-shadow(0 1px 3px rgb(0 0 0 / 70%));
}

.ability.active .ab-art,
.ability.ready .ab-art {
  filter: brightness(1.45) saturate(1.15);
}

.ability.armed .ab-art {
  filter: brightness(1.4) saturate(1.1);
}

.ability .ab-key {
  position: absolute;
  top: 4px;
  left: 7px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: rgb(240 250 245 / 90%);
  text-shadow: 0 1px 2px rgb(0 0 0 / 85%);
  z-index: 1;
}

.ability .ab-value {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: rgb(240 250 245 / 92%);
  text-shadow: 0 1px 2px rgb(0 0 0 / 85%);
  z-index: 1;
}

.ability.ready .ab-value { color: var(--forgeax-hud-accent); }

.ability.active .ab-value {
  color: var(--forgeax-hud-accent);
  text-shadow: 0 0 8px rgb(255 181 46 / 45%);
}

.ability.empty { opacity: 0.38; }

/* Core charge underline: fills 0 -> 100% with eliminations. */
.ability .ab-bar {
  position: absolute;
  left: 7px;
  right: 7px;
  bottom: 6px;
  height: 3px;
  background: #0d1526;
  box-shadow: inset 0 0 0 1px var(--kit-line);
}

.ability .ab-bar i {
  display: block;
  height: 100%;
  width: 0;
  background: var(--forgeax-hud-accent);
  transition: width 160ms linear;
}

/* Hold-to-throw: the frag tile lights up while G is held (aiming only). */
.ability.armed {
  box-shadow: inset 0 0 0 1px var(--forgeax-hud-accent), 0 0 10px rgb(255 176 46 / 30%);
}

/* The core is the biggest instrument in the corner, like TTF2's titan
   indicator: same tile shape, one size up, warm rim light. */
.ability.ult {
  width: 108px;
  height: 108px;
  box-shadow: inset 0 0 0 2px rgb(255 120 46 / 60%), 0 0 18px rgb(255 120 46 / 25%);
}

.ability.ult .ab-value { font-size: 16px; }

/* Charge bar, TTF2-style: a single white vertical bar riding the frame's
   right edge with a small inset. Multiple charges split the bar into stacked
   segments with a thin gap between them; the bar spans the frame height. */
.ability .ab-charges {
  position: absolute;
  top: 9px;
  bottom: 9px;
  right: 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ability .ab-charges i {
  flex: 1;
  width: 4px;
  /* --fill paints the segment from the bottom up: 100% = carried charge,
     0% = spent, anything between = the regeneration clock running. */
  background: linear-gradient(
    to top,
    #f0faf5 var(--fill, 100%),
    rgb(240 250 245 / 0%) var(--fill, 100%)
  );
  box-shadow: 0 0 6px rgb(240 250 245 / 45%);
}

.ability .ab-charges.cooling i {
  opacity: 0.22;
  box-shadow: none;
}

.gunbox {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

/* The one weapon frame: icon left, big count right, TTF2-style. */
.gunmain {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px 7px 12px;
  background: linear-gradient(180deg, var(--kit-panel-2), var(--kit-panel));
  box-shadow: inset 0 0 0 1px var(--kit-line);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
}

.gun-icon {
  width: 58px;
  height: 26px;
  object-fit: contain;
  filter: brightness(0) invert(1) drop-shadow(0 1px 1px rgb(0 0 0 / 65%));
  opacity: 0.9;
}

/* The reserve weapon: a faint dark silhouette tucked under the live frame.
   Switching (1/2) swaps the two images inside their frames. */
.gunghost {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 1px 12px;
  margin-left: 6px;
  opacity: 0.75;
}

.gunghost img {
  width: 38px;
  height: 17px;
  object-fit: contain;
  filter: brightness(0) invert(0.55);
  opacity: 0.85;
}

.gunghost .wkey {
  font-size: 9px;
  color: var(--forgeax-hud-dim);
  opacity: 0.8;
}

/* Damage vignette: a red edge flash, strongest the frame you are hit. */
.hurt {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse at center, rgb(120 0 0 / 0%) 40%, rgb(175 22 10 / 58%) 100%);
  opacity: 0;
  transition: opacity 200ms linear;
}

.hurt.on {
  opacity: 1;
  transition: opacity 40ms linear;
}

/* Directional damage ring: the arc rotates to the side the shot came from, so
   a hit taken through a gap in cover is explainable instead of mysterious. */
.hurtdir {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 220px;
  height: 220px;
  margin: -110px 0 0 -110px;
  opacity: 0;
  transition: opacity 260ms linear;
}

.hurtdir.on {
  opacity: 1;
  transition: opacity 40ms linear;
}

.hurtdir i {
  position: absolute;
  left: 50%;
  top: 0;
  width: 64px;
  height: 6px;
  margin-left: -32px;
  border-radius: 3px;
  /* Bright enough to read through the red hurt vignette that fires with it. */
  background: #ffc9bd;
  box-shadow: 0 0 4px rgb(30 4 2 / 80%), 0 0 14px rgb(255 70 40 / 95%);
}

/* ---- target readout (what the crosshair is on) -------------------------- */
.target {
  position: absolute;
  left: 50%;
  top: calc(50% + 30px);
  min-width: 152px;
  transform: translateX(-50%);
  text-align: center;
  opacity: 0;
  transition: opacity 90ms linear;
}

.target.on { opacity: 1; }

.target-name {
  font-size: 10px;
  letter-spacing: 0.2em;
  color: var(--forgeax-hud-dim);
}

.target.zone-head .target-name { color: var(--forgeax-hud-accent); }

.target-hp {
  margin-left: 6px;
  font-size: 11px;
  color: var(--forgeax-hud-fg);
}

.target-bar {
  margin: 5px auto 0;
  height: 3px;
  width: 132px;
  background: rgb(233 238 245 / 18%);
  overflow: hidden;
}

.target-bar i {
  display: block;
  height: 100%;
  width: 100%;
  background: #ff7a4d;
  transition: width 90ms linear;
}

/* ---- damage numbers ----------------------------------------------------- */
/* One transient label per landed round: anchored where the round hit, then
   thrown upwards with a fast punch-in and a fade that starts late. The realm
   only says "this number appeared here" and CSS owns the whole life cycle, so
   a 846 rpm burst can never leave a label stuck on the screen.

   Flight, punch-in and fade are deliberately three animations on three
   different properties. Sharing one keyframe list made the number stall in
   mid-air: CSS easing is applied between every pair of keyframes, so a path
   with a mid stop (up, hold, up) decelerated to a standstill twice. The label
   now has one monotonic transform for the rise, the independent 'scale'
   property for the punch-in, and an opacity-only track for the fade. */
.pops {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.pop {
  position: absolute;
  transform: translate(-50%, -50%);
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  line-height: 1;
  color: #fdf6e3;
  /* The dark rim is what keeps a 16px number readable against a bright wall. */
  text-shadow:
    0 0 2px rgb(0 0 0 / 95%),
    0 1px 2px rgb(0 0 0 / 90%),
    0 0 9px rgb(255 176 46 / 35%);
  will-change: transform, opacity;
  animation: dmg-fade 780ms linear forwards;
}

.pop > span {
  display: block;
  animation:
    dmg-rise 780ms cubic-bezier(0.16, 0.78, 0.3, 1) forwards,
    dmg-punch 180ms cubic-bezier(0.2, 1.5, 0.5, 1) forwards;
}

/* Headshots: bigger, amber, and a slower float, so the eye catches the crit
   before the body numbers of the same burst. */
.pop.head {
  font-size: 27px;
  color: var(--forgeax-hud-accent);
  text-shadow:
    0 0 2px rgb(0 0 0 / 95%),
    0 2px 3px rgb(0 0 0 / 92%),
    0 0 16px rgb(255 140 20 / 80%);
  animation-duration: 900ms;
}

.pop.head > span {
  animation-duration: 900ms, 180ms;
}

/* The flight: start a hair low, end at the per-pop drift and rise. Two
   keyframes only - any middle stop is a stop the eye can see. */
@keyframes dmg-rise {
  from {
    transform: translate(0, 7px);
  }
  to {
    transform: translate(var(--pop-dx, 0px), calc(var(--pop-dy, 0px) - var(--pop-rise, 52px)));
  }
}

/* The punch-in: overshoot once, settle, and stay. Kept on the separate 'scale'
   property so it never competes with the transform the flight owns. */
@keyframes dmg-punch {
  from {
    scale: 0.45;
  }
  60% {
    scale: 1.16;
  }
  to {
    scale: 1;
  }
}

/* The fade: hold full opacity for two thirds of the life, then go. */
@keyframes dmg-fade {
  0% {
    opacity: 0;
  }
  9% {
    opacity: 1;
  }
  66% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}

.speed {
  position: absolute;
  right: 28px;
  bottom: 26px;
  width: 190px;
  padding: 10px 12px;
  border-right: 2px solid var(--forgeax-hud-accent);
  text-align: right;
  background: linear-gradient(270deg, rgb(6 10 16 / 62%), rgb(6 10 16 / 0%));
}

.speed-value {
  font-size: 30px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1;
}

.speed-value small {
  margin-left: 4px;
  font-size: 11px;
  color: var(--forgeax-hud-dim);
}

.speed-bar {
  margin-top: 7px;
  height: 3px;
  background: rgb(233 238 245 / 16%);
  overflow: hidden;
}

.speed-bar i {
  display: block;
  height: 100%;
  width: 0%;
  background: var(--forgeax-hud-accent);
  transition: width 70ms linear;
}

.state {
  margin-top: 7px;
  font-size: 11px;
  letter-spacing: 0.18em;
  color: var(--forgeax-hud-dim);
}

.state.wallrun { color: var(--forgeax-hud-accent); }
.state.slide { color: #64d2ff; }
.state.air { color: var(--forgeax-hud-fg); }

.jumps {
  margin-top: 5px;
  min-height: 13px;
  font-size: 11px;
  letter-spacing: 0.18em;
  color: #64d2ff;
}

.pos {
  margin-top: 3px;
  font-size: 9px;
  letter-spacing: 0.08em;
  color: rgb(233 238 245 / 32%);
}

.ammo-value {
  font-size: 30px;
  font-weight: 600;
  line-height: 1;
}

.ammo-value.low { color: var(--forgeax-hud-danger); }

.ammo-max {
  font-size: 12px;
  color: var(--forgeax-hud-dim);
}

.ammo-status {
  min-width: 70px;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--forgeax-hud-accent);
  text-align: right;
}

.footer {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 136px;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  font-size: 11px;
  letter-spacing: 0.02em;
  color: var(--forgeax-hud-dim);
}

.hint { max-width: 62vw; }

.fullscreen {
  pointer-events: auto;
  margin: 0;
  padding: 4px 10px;
  border: 1px solid rgb(233 238 245 / 32%);
  border-radius: 4px;
  background: rgb(6 10 16 / 55%);
  color: inherit;
  font: inherit;
  letter-spacing: 0.08em;
  cursor: pointer;
}

.fullscreen:hover {
  border-color: var(--forgeax-hud-accent);
  color: var(--forgeax-hud-accent);
}
/* Modern-skin plate for the fullscreen button, matching the new panels. */
.hud .fullscreen {
  border: 0;
  border-radius: 0;
  padding: 7px 14px;
  font-weight: 700;
  letter-spacing: 0.14em;
  background: linear-gradient(180deg, #26282c, #1c1e21);
  box-shadow: inset 0 0 0 1px #45494f;
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
}
.hud .fullscreen:hover { background: #45494f; color: var(--forgeax-hud-accent); }

.lock {
  position: absolute;
  left: 50%;
  top: calc(50% + 152px);
  transform: translateX(-50%);
  padding: 6px 14px;
  border: 1px solid rgb(233 238 245 / 24%);
  background: rgb(6 10 16 / 55%);
  font-size: 11px;
  letter-spacing: 0.14em;
  opacity: 1;
  transition: opacity 140ms linear;
}

:host(.locked) .lock { opacity: 0; }

.banner {
  position: absolute;
  left: 50%;
  top: calc(50% - 96px);
  transform: translateX(-50%);
  padding: 8px 18px;
  border: 1px solid rgb(255 92 92 / 45%);
  background: rgb(24 6 6 / 62%);
  color: #ffd9d9;
  font-size: 13px;
  letter-spacing: 0.22em;
  opacity: 0;
  transition: opacity 160ms linear;
}

.banner.on { opacity: 1; }

/* ---- wave strip --------------------------------------------------------- */
/* Persistent top-centre readout. The banner is a transient shout (wave start,
   cleared, redeploy); this is the steady "where am I in the run" number, so it
   must survive between waves and never time out. Hidden in the range. */
.wave {
  position: absolute;
  left: 50%;
  top: 16px;
  transform: translateX(-50%);
  padding: 5px 14px 6px;
  border-top: 2px solid var(--forgeax-hud-accent);
  background: linear-gradient(180deg, rgb(6 10 16 / 78%), rgb(6 10 16 / 44%));
  color: var(--mk-text);
  font-size: 12px;
  letter-spacing: 0.2em;
  white-space: nowrap;
  opacity: 0;
  transition: opacity 140ms linear;
}

.wave.on { opacity: 1; }

/* ---- round result ------------------------------------------------------- */
/* Full-bleed dim with a single card. Pointer events stay on so RETRY works
   after Esc frees the mouse; the realm is already stopped, so nothing behind
   the dim is still shooting. */
.result {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 50% 42%, rgb(10 12 16 / 72%), rgb(4 5 7 / 92%));
  pointer-events: auto;
}

.result.on { display: flex; }

.result-card {
  min-width: 360px;
  padding: 26px 34px 24px;
  border: 1px solid var(--mk-line);
  border-top: 3px solid var(--forgeax-hud-accent);
  background: rgb(12 14 18 / 96%);
  text-align: center;
  box-shadow: 0 24px 80px rgb(0 0 0 / 62%);
}

.result-title {
  margin: 0 0 6px;
  font-size: 34px;
  font-weight: 600;
  letter-spacing: 0.24em;
  color: var(--mk-amber);
}

.result[data-outcome='defeat'] .result-title { color: #ff6b6b; }

.result-sub {
  margin: 0 0 20px;
  font-size: 11px;
  letter-spacing: 0.18em;
  color: var(--mk-dim);
}

.result-retry {
  padding: 10px 30px;
  border: 1px solid var(--forgeax-hud-accent);
  background: rgb(245 166 35 / 12%);
  color: var(--mk-text);
  font: inherit;
  font-size: 13px;
  letter-spacing: 0.24em;
  cursor: pointer;
}

.result-retry:hover { background: rgb(245 166 35 / 26%); }

.result-hint {
  margin: 14px 0 0;
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--mk-dim);
}

/* ---- game master panel -------------------------------------------------- */
/* Hidden until F1. Pointer events are on so the steppers work once the mouse
   is free (Esc); the hotkeys below work while the camera is still locked. */
.gm {
  position: absolute;
  left: 28px;
  /* Below the minimap, which owns the top-left corner full time. */
  top: 216px;
  width: 272px;
  padding: 10px 12px 11px;
  border: 1px solid rgb(255 176 46 / 34%);
  border-left: 2px solid var(--forgeax-hud-accent);
  background: rgb(6 10 16 / 80%);
  font-size: 11px;
  letter-spacing: 0.08em;
  pointer-events: auto;
  display: none;
}

.gm.on { display: block; }

.gm header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 7px;
  color: var(--forgeax-hud-accent);
  letter-spacing: 0.18em;
}

.gm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
}

.gm-row label {
  color: var(--forgeax-hud-dim);
  letter-spacing: 0.12em;
}

.gm-row b {
  margin-left: 4px;
  color: var(--forgeax-hud-fg);
  font-size: 12px;
  font-weight: 600;
}

.gm-row .unit {
  margin-left: 3px;
  font-size: 10px;
  color: rgb(233 238 245 / 38%);
}

.gm-step {
  display: flex;
  gap: 4px;
}

.gm button {
  pointer-events: auto;
  padding: 2px 8px;
  border: 1px solid rgb(233 238 245 / 22%);
  border-radius: 3px;
  background: rgb(233 238 245 / 8%);
  color: inherit;
  font: inherit;
  letter-spacing: 0.1em;
  cursor: pointer;
}

.gm button:hover {
  border-color: var(--forgeax-hud-accent);
  color: var(--forgeax-hud-accent);
}

.gm button.on {
  border-color: var(--forgeax-hud-accent);
  background: rgb(255 176 46 / 20%);
  color: var(--forgeax-hud-accent);
}

.gm button.off {
  border-color: rgb(255 90 60 / 50%);
  color: var(--forgeax-hud-danger);
}

.gm-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}

.gm-actions button { flex: 1; padding: 4px 0; }

.gm-keys {
  margin-top: 8px;
  color: rgb(233 238 245 / 38%);
  font-size: 10px;
  line-height: 1.55;
  letter-spacing: 0.03em;
}

/* ---- game-hud skin: scifi ----------------------------------------------
   Visual layer from threejsassets/game-hud (MIT): blue-steel panels, chamfered
   corners, cyan rim light and an amber signal colour. Loaded as a trailing
   override so layout, data-part hooks, the reticle, damage pops and the GM
   panel keep their existing behaviour. Only appearance is restyled here. */
.hud {
  --forgeax-hud-fg: #f2f6ff;
  --forgeax-hud-dim: #94a5c9;
  --forgeax-hud-accent: #ffb52e;
  --forgeax-hud-danger: #e5364a;
  --kit-line: #3c5183;
  --kit-edge: #38b6ff;
  --kit-panel: rgb(19 28 48 / 88%);
  --kit-panel-2: rgb(37 53 92 / 84%);
}

/* The target readout stays plain on purpose: it is a transient debug aid over
   a dummy, not a permanent HUD instrument, so dressing it as a kit panel just
   draws the eye away from the crosshair. */
.hud .ability,
.hud .wslot,
.hud .speed,
.hud .gm {
  background: linear-gradient(180deg, var(--kit-panel-2), var(--kit-panel));
  box-shadow: inset 0 0 0 1px var(--kit-line), 0 0 16px rgb(56 182 255 / 18%);
}

.hud .wslot.on {
  box-shadow: inset 0 0 0 1px var(--kit-edge), 0 0 14px rgb(56 182 255 / 22%);
}

.hud .speed {
  clip-path: polygon(calc(100% - 12px) 0, 100% 12px, 100% 100%, 12px 100%, 0 calc(100% - 12px), 0 0);
}

.hud .speed-bar {
  height: 7px;
  background: #0d1526;
  box-shadow: inset 0 0 0 1px var(--kit-line);
}

.hud .speed-bar i {
  background: linear-gradient(90deg, #e5364a, #ffb52e);
  box-shadow: 0 0 8px rgb(255 181 46 / 55%);
}

.hud .ammo-value { font-weight: 900; letter-spacing: 0.02em; }
.hud .ammo-status,
.hud .state { text-shadow: 0 0 8px rgb(255 181 46 / 45%); }

/* ---- pilot card + modal panels: modern skin -----------------------------
   Matte military plates, amber signal, hard chamfers. Kept self-contained here
   instead of loading the kit's whole stylesheet so the reticle / pops / GM
   markup above keep their own rules. */
.hud {
  --mk-panel: rgb(24 26 30 / 96%);
  --mk-panel-2: rgb(38 40 45 / 96%);
  --mk-line: #45494f;
  --mk-amber: #f5a623;
  --mk-text: #f2f3f5;
  --mk-dim: #9a9ea6;
  --mk-shape: polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px);
}

.modal-panel {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: rgb(8 9 12 / 62%);
  pointer-events: auto;
  z-index: 60;
}
.modal-panel.on { display: flex; }
.mk-panel {
  width: 440px;
  max-width: 92vw;
  max-height: 86vh;
  overflow: auto;
  padding: 0 0 18px;
  background: linear-gradient(180deg, var(--mk-panel-2), var(--mk-panel));
  clip-path: polygon(16px 0, 100% 0, 100% calc(100% - 16px), calc(100% - 16px) 100%, 0 100%, 0 16px);
  box-shadow: inset 0 0 0 1px var(--mk-line), 0 18px 60px rgb(0 0 0 / 60%);
}
.mk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px 12px;
  border-bottom: 1px solid var(--mk-line);
}
.mk-head h3 { margin: 0; font: 800 18px/1 "Bahnschrift", system-ui, sans-serif; letter-spacing: 0.2em; color: var(--mk-text); }
.mk-head h3::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 10px; background: var(--mk-amber); }
.mk-close { font-size: 10px; letter-spacing: 0.12em; color: var(--mk-dim); cursor: pointer; }
.mk-actions { margin: 16px 20px 0; display: flex; gap: 8px; }
.mk-actions button,
.pause-btns button {
  flex: 1;
  padding: 10px 8px;
  border: 0;
  font: 700 11px/1 "Bahnschrift", system-ui, sans-serif;
  letter-spacing: 0.12em;
  color: var(--mk-text);
  background: var(--mk-panel-2);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
  cursor: pointer;
}
.mk-actions button:hover,
.pause-btns button:hover { background: #45494f; }
.pause-btns .mk-primary { background: var(--mk-amber); color: #131418; }

.sk-pts { margin: 16px 20px 10px; font-size: 11px; letter-spacing: 0.16em; color: var(--mk-dim); }
.sk-pts b { float: right; font: 900 20px/1 "Bahnschrift", system-ui, sans-serif; color: var(--mk-amber); }
.sk-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 0 20px; }
.sk-node {
  position: relative;
  min-height: 84px;
  padding: 12px 8px 10px;
  border: 1px solid var(--mk-line);
  background: #131418;
  color: var(--mk-text);
  text-align: center;
  cursor: pointer;
}
.sk-node:hover:not(:disabled) { border-color: var(--mk-amber); }
.sk-node:disabled { opacity: 0.45; cursor: not-allowed; }
.sk-icon { font-size: 19px; line-height: 1; color: var(--mk-amber); }
.sk-name { margin-top: 7px; font: 700 10px/1.2 "Bahnschrift", system-ui, sans-serif; letter-spacing: 0.1em; }
.sk-rank { margin-top: 6px; font-size: 10px; color: var(--mk-dim); letter-spacing: 0.16em; }
.sk-effect { margin-top: 5px; font-size: 9px; line-height: 1.2; color: var(--mk-amber); }
.sk-node.maxed .sk-rank,
.sk-node.maxed .sk-effect { color: var(--mk-amber); }

.set-row { display: flex; align-items: center; gap: 12px; margin: 14px 20px; }
.set-row label { flex: 0 0 132px; font-size: 11px; letter-spacing: 0.1em; color: var(--mk-dim); }
.set-row input[type="range"] { flex: 1; accent-color: var(--mk-amber); }
.set-row b { flex: 0 0 62px; text-align: right; font: 700 11px/1 "Bahnschrift", system-ui, sans-serif; color: var(--mk-text); }
.set-colors { display: flex; gap: 7px; }
.set-colors button {
  width: 20px; height: 20px; border: 2px solid transparent; cursor: pointer;
  clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
}
.set-colors button.sel { border-color: var(--mk-text); }

.pause-info { margin: 18px 20px; font-size: 12px; letter-spacing: 0.16em; color: var(--mk-dim); }
.pause-info span { float: right; color: var(--mk-amber); }
.pause-btns { display: grid; gap: 8px; margin: 0 20px; }
.pause-keys {
  margin: 4px 20px 0;
  padding: 12px 14px;
  background: #131418;
  box-shadow: inset 0 0 0 1px var(--mk-line);
  font-size: 10px;
  line-height: 1.9;
  color: var(--mk-dim);
}
.pause-keys b { display: inline-block; min-width: 62px; color: var(--mk-amber); letter-spacing: 0.1em; }
.pause-hint { margin: 14px 20px 0; font-size: 10px; letter-spacing: 0.1em; color: var(--mk-dim); text-align: center; }

/* Player-selected crosshair colour. --ch-color defaults to the shipped amber
   so an untouched config paints exactly what it did before. */
.crosshair { --ch-color: #f0faf5; }
.crosshair .ch-up,
.crosshair .ch-down,
.crosshair .ch-left,
.crosshair .ch-right,
.crosshair .ch-dot { background: var(--ch-color); }
.crosshair[data-weapon='wingman'] .ch-ring { border-color: var(--ch-color); }
`;

export const HUD_HTML = `
<div class="pops" data-part="pops" aria-hidden="true"></div>

<div class="crosshair" data-part="crosshair" data-weapon="car" aria-hidden="true">
  <span class="ch-up"></span>
  <span class="ch-down"></span>
  <span class="ch-left"></span>
  <span class="ch-right"></span>
  <span class="ch-ring"></span>
  <span class="ch-dot"></span>
  <span class="ch-hit" data-part="hit"></span>
</div>

<span class="probe-only" data-part="recoil"></span>

<span class="probe-only" data-part="dmg"></span>
<span class="probe-only" data-part="shot-debug"></span>

<!-- Pilot vitals and kill count have no visible UI any more (TTF2 layout),
     but the headless probes still assert on them, so they live on as
     invisible machine-readable mirrors. -->
<span class="probe-only" data-part="hp">100</span>

<span class="probe-only" data-part="kills"></span>

<div class="target" data-part="target">
  <div>
    <span class="target-name" data-part="target-name"></span><span class="target-hp" data-part="target-hp"></span>
  </div>
  <div class="target-bar"><i data-part="target-bar"></i></div>
</div>

<div class="hurt" data-part="hurt"></div>

<div class="hurtdir" data-part="hurtdir"><i></i></div>

<div class="minimap" aria-hidden="true">
  <canvas data-part="minimap" width="176" height="176"></canvas>
</div>

<!-- Exact blip positions (pilot-local metres, "r,f;r,f;..."). The radar is a
     drawing; probes that need to reason about enemy movement read this. -->
<span class="probe-only" data-part="blips"></span>

<!-- Per-dummy perception state ("idle,alert,engage,search"). Nothing is drawn
     from it; the AI probes assert on it so they test intent, not pixels. -->
<span class="probe-only" data-part="enemy-states"></span>

<!-- Per-dummy threat profile ("assault:100,marksman:90,heavy:240"). Static; it
     exists so a probe can prove the kits really differ. -->
<span class="probe-only" data-part="enemy-kits"></span>

<!-- Per-dummy live health ("80/100", 0 for a corpse). -->
<span class="probe-only" data-part="enemy-health"></span>

<!-- TTF2 pilot corner, one bottom-anchored row: big core tile far left,
     then tactical, then ordnance, with the weapon box right of ordnance
     (its reserve silhouette hangs below the box). Tile art is cropped from
     the user-supplied TTF2 screenshots; key letter and charge bar overlay. -->
<div class="cluster">
  <div class="ability ult" data-part="ab-ult">
    <img class="ab-art" alt="" src="${CORE_ICON_DATA_URL}">
    <span class="ab-key">X</span>
    <span class="ab-value" data-part="ab-ult-val">0%</span>
    <span class="ab-bar"><i data-part="ab-ult-bar"></i></span>
  </div>
  <div class="ability" data-part="ab-stim">
    <img class="ab-art" alt="STIM" src="${STIM_ICON_DATA_URL}">
    <span class="ab-key">Q</span>
    <span class="ab-charges" data-part="ab-stim-charges"><i></i></span>
    <span class="probe-only" data-part="ab-stim-val">READY</span>
  </div>
  <div class="ability" data-part="ab-frag">
    <img class="ab-art" alt="FRAG" src="${FRAG_ICON_DATA_URL}">
    <span class="ab-key">G</span>
    <span class="ab-charges" data-part="ab-frag-charges"><i></i><i></i></span>
    <span class="probe-only" data-part="ab-frag-val">2</span>
  </div>
  <div class="gunbox">
    <div class="gunmain">
      <img class="gun-icon" data-part="weapon-icon" alt="CAR SMG" src="${CAR_ICON_DATA_URL}">
      <span class="ammo-value" data-part="ammo">30</span>
      <span class="ammo-max" data-part="ammo-max">| 30</span>
      <span class="ammo-status probe-only" data-part="ammo-status"></span>
    </div>
    <div class="gunghost">
      <span class="wkey" data-part="weapon-ghost-key">2</span>
      <img data-part="weapon-ghost" alt="WINGMAN" src="${WINGMAN_ICON_DATA_URL}">
    </div>
  </div>
</div>

<div class="speed">
  <div class="speed-value"><span data-part="speed">0.0</span><small>m/s</small></div>
  <div class="speed-bar"><i data-part="speed-bar"></i></div>
  <div class="state" data-part="state">GROUND</div>
  <div class="jumps" data-part="jumps"></div>
  <div class="pos" data-part="pos"></div>
</div>

<div class="footer">
  <span class="hint" data-part="hint"></span>
  <button type="button" class="fullscreen" data-action="fullscreen">Fullscreen</button>
</div>

<div class="banner" data-part="banner"></div>

<div class="wave" data-part="wave"></div>

<div class="result" data-part="result">
  <div class="result-card">
    <h1 class="result-title" data-part="result-title">VICTORY</h1>
    <p class="result-sub" data-part="result-sub"></p>
    <button type="button" class="result-retry" data-action="retry">RETRY</button>
    <p class="result-hint">F2 · RANGE</p>
  </div>
</div>

<div class="gm" data-part="gm">
  <header><span>GAME MASTER</span><span>F1</span></header>
  <div class="gm-row">
    <label>ENEMIES</label>
    <button type="button" data-action="gm-enemies" data-part="gm-enemies">ON</button>
  </div>
  <div class="gm-row">
    <label>ENEMY AI</label>
    <button type="button" data-action="gm-enemy-ai" data-part="gm-enemy-ai">OFF</button>
  </div>
  <div class="gm-row">
    <label>MY DAMAGE<b data-part="gm-player-dmg">20</b><span class="unit" data-part="gm-player-head">/ 30 head</span></label>
    <span class="gm-step">
      <button type="button" data-action="gm-player-down">−</button>
      <button type="button" data-action="gm-player-up">+</button>
    </span>
  </div>
  <div class="gm-row">
    <label>ENEMY DAMAGE<b data-part="gm-enemy-dmg">7</b></label>
    <span class="gm-step">
      <button type="button" data-action="gm-enemy-down">−</button>
      <button type="button" data-action="gm-enemy-up">+</button>
    </span>
  </div>
  <div class="gm-row">
    <label>ENEMY HP<b data-part="gm-enemy-hp">100</b></label>
    <span class="gm-step">
      <button type="button" data-action="gm-hp-down">−</button>
      <button type="button" data-action="gm-hp-up">+</button>
    </span>
  </div>
  <div class="gm-actions">
    <button type="button" data-action="gm-respawn">RESPAWN</button>
    <button type="button" data-action="gm-revive">REVIVE</button>
    <button type="button" data-action="gm-reset">RESET</button>
  </div>
  <div class="gm-keys">
    F1 close · 1 enemies · 4 enemy ai · 2 respawn · 3 revive · 0 reset<br>
    [ ] my dmg · , . enemy dmg · - = enemy hp
  </div>
</div>

<!-- Modal panels. Each has a data-part on the root so probes can read .on. -->
<div class="modal-panel skills" data-part="skills">
  <section class="mk-panel">
    <header class="mk-head"><h3>SKILLS</h3><span class="mk-close" data-action="close-panel">ESC</span></header>
    <div class="sk-pts">SKILL POINTS <b data-part="sk-points">0</b></div>
    <div class="sk-grid" data-part="sk-grid"></div>
    <div class="mk-actions"><button type="button" data-action="sk-reset">RESET POINTS</button></div>
  </section>
</div>

<div class="modal-panel settings" data-part="settings">
  <section class="mk-panel">
    <header class="mk-head"><h3>OPTIONS</h3><span class="mk-close" data-action="close-panel">ESC</span></header>
    <div class="set-row"><label for="set-sens">Mouse sensitivity</label><input id="set-sens" type="range" data-part="set-sens"><b data-part="set-sens-val">0.0022</b></div>
    <div class="set-row"><label for="set-fov">Field of view</label><input id="set-fov" type="range" data-part="set-fov"><b data-part="set-fov-val">73°</b></div>
    <div class="set-row"><label for="set-vol">Volume</label><input id="set-vol" type="range" data-part="set-vol"><b data-part="set-vol-val">80%</b></div>
    <div class="set-row"><label for="set-shake">Screen shake</label><input id="set-shake" type="range" data-part="set-shake"><b data-part="set-shake-val">100%</b></div>
    <div class="set-row"><label>Crosshair</label><span class="set-colors" data-part="set-colors"></span></div>
    <div class="mk-actions"><button type="button" data-action="set-reset">RESTORE DEFAULTS</button></div>
  </section>
</div>

<div class="modal-panel pause" data-part="pause">
  <section class="mk-panel">
    <header class="mk-head"><h3>PAUSED</h3></header>
    <div class="pause-info">PILOT RANGE</div>
    <div class="pause-btns">
      <button type="button" class="mk-primary" data-action="pause-resume">RESUME</button>
      <button type="button" data-action="pause-skills">SKILLS</button>
      <button type="button" data-action="pause-settings">OPTIONS</button>
      <button type="button" data-action="pause-restart">RESTART</button>
    </div>
    <div class="pause-keys">
      <div><b>MOVE</b> WASD · Shift run/walk · Space jump / double jump · Ctrl slide</div>
      <div><b>WALL RUN</b> hold W while looking down the wall, Space to kick</div>
      <div><b>AIR</b> A/D + mouse turn = strafe boost</div>
      <div><b>FIRE</b> LMB · R reload · 1 CAR SMG / 2 Wingman</div>
      <div><b>SKILL</b> Q stim (+35% speed) · G frag grenade · X core (x2 damage)</div>
      <div><b>MENU</b> K skills · O options · F1 game master · F fullscreen</div>
    </div>
    <div class="pause-hint">ESC resume</div>
  </section>
</div>

<div class="lock">Click to take control</div>
`;
