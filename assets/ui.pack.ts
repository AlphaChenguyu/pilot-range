import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import type { Plugin } from '@forgeax/engine/plugin';
import type { GameHost } from '@forgeax/engine/app';
import { PACKAGE_IDS } from './shared/asset-refs.ts';
import { createSfx, type SfxName } from './hud-audio.ts';
import { HUD_CSS, HUD_HTML, WEAPON_ICONS, WEAPON_LABELS } from './hud-markup.ts';
import { GM_CHANNEL } from './gameplay/gm.ts';
import {
  CROSSHAIR_COLOURS,
  DEFAULT_CONFIG,
  PERKS,
  PERK_IDS,
  PERK_MAX_RANK,
  PLAYER_CHANNEL,
  SETTINGS_LIMITS,
  bonusesOf,
  deserialise,
  resetPerks,
  serialise,
  spendPoint,
  unspentPoints,
  type PerkId,
  type PlayerConfig,
} from './gameplay/player-config.ts';

/** Channel the Engine-realm gameplay plugin streams pilot state on. */
export const HUD_CHANNEL = 'pilot/hud';

/**
 * The camera's base vertical FOV, in degrees. Only used to turn the bloom cone
 * (radians, published by the realm) into a pixel gap on the crosshair; it is a
 * copy of `BASE_FOV` in gameplay.ts because the presentation realm cannot
 * import the gameplay realm's module graph.
 */
const BASE_FOV_DEG = (1.28 * 180) / Math.PI;

/**
 * One damage-number event, mirrored from `gameplay/damage-pop.ts`.
 *
 * `x`/`y` are percentages of the viewport: the gameplay realm owns the camera
 * and projects there, so the HUD never needs a projection matrix of its own.
 */
export interface DamagePopEvent {
  /** Monotonic id, used as the DOM key and by headless probes. */
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly value: number;
  readonly head: boolean;
}

export interface HudMessage {
  readonly channel: typeof HUD_CHANNEL;
  readonly speed?: number;
  readonly state?: 'ground' | 'slide' | 'wallrun' | 'air';
  readonly ammo?: number;
  readonly magazine?: number;
  /** Active weapon slot; the ammo bar swaps its icon and label with it. */
  readonly weapon?: 'car' | 'wingman';
  /** Seconds left of the swap lockout, for the "DRAWING" readout. */
  readonly drawTime?: number;
  readonly sprint?: boolean;
  readonly reloading?: boolean;
  readonly jumps?: number;
  readonly hit?: boolean;
  /** The last shot landed on a head hitbox. */
  readonly hitHead?: boolean;
  /** Pilot vitals. */
  readonly hp?: number;
  readonly maxHp?: number;
  readonly kills?: number;
  readonly hurt?: boolean;
  /** Screen-space bearing of the last hit: 0 ahead, +90 right, ±180 behind. */
  readonly hurtDir?: number;
  /** Last damage dealt, shown for a moment next to the crosshair. */
  readonly dmg?: number;
  /** Probe-only one-line verdict of the last resolveShot call. */
  readonly shotDebug?: string;
  readonly dmgZone?: 'body' | 'head';
  /**
   * Transient damage numbers, one entry per landed round. Sent immediately
   * when the round lands rather than on the 12 Hz HUD tick.
   */
  readonly pops?: readonly DamagePopEvent[];
  /** Dummy under the crosshair. Empty name hides the readout. */
  readonly targetName?: string;
  readonly targetHp?: number;
  readonly targetMax?: number;
  readonly targetZone?: 'body' | 'head';
  /** Debug coordinates for headless probes: pilot capsule center. */
  readonly posX?: number;
  readonly posY?: number;
  readonly posZ?: number;
  /** Enemy tracking multiplier (1 = standing still, lower = harder to hit). */
  readonly evade?: number;
  /** Camera heading in whole degrees (0..359), for the debug readout. */
  readonly hdg?: number;
  /** Smoothed camera field of view in degrees, for the debug readout. */
  readonly fov?: number;
  /** Recoil climb of the current burst, degrees (up / right). Debug + probe. */
  readonly recoilUp?: number;
  readonly recoilSide?: number;
  /**
   * The eased climb the camera (and therefore the reticle) is using, degrees.
   * Debug + probe only: comparing it with `recoilUp` is what shows a shot's
   * rise is spread over frames instead of arriving in one.
   */
  readonly recoilViewUp?: number;
  /** Bloom cone the next round inherits, degrees. Drives the crosshair gap. */
  readonly spread?: number;
  readonly locked?: boolean;
  readonly sfx?: SfxName;
  /** Stereo position for a spatially placed sound: -1 left … +1 right. */
  readonly sfxPan?: number;
  /** Distance falloff for a spatially placed sound, 0..1 scale. */
  readonly sfxGain?: number;
  /** Centred transient text, e.g. the redeploy notice after a fall. */
  readonly banner?: string;
  /** Steady top-centre run readout: "WAVE 2/3 · 5 LEFT", "" in the range. */
  readonly wave?: string;
  /** 1-based wave the realm is on; drives the result card's stats line. */
  readonly roundWave?: number;
  /** Total waves in a run (length of the realm's wave table). */
  readonly roundWaves?: number;
  /**
   * Round outcome, or `null` while a run is live / in the range. `undefined`
   * means "no news" and never opens or closes the card.
   */
  readonly roundResult?: 'victory' | 'defeat' | null;
  readonly command?: 'fullscreen';
  /** Live GM values, echoed so the panel shows the realm's copy, not its own. */
  readonly gmEnemies?: boolean;
  readonly gmEnemyAi?: boolean;
  readonly gmPlayerDamage?: number;
  readonly gmEnemyDamage?: number;
  readonly gmEnemyHp?: number;
  /** Player progression + pause state, echoed from the realm. */
  readonly xp?: number;
  readonly level?: number;
  readonly paused?: boolean;
  /** Abilities: stim seconds left, its cooldown, core charge % / seconds left. */
  readonly stim?: number;
  readonly stimCd?: number;
  readonly ult?: number;
  readonly ultLeft?: number;
  /** Frag grenades carried. */
  readonly frags?: number;
  /** Progress toward the next grenade, 0..1 (1 when the belt is full). */
  readonly fragRegen?: number;
  /** Hold-to-throw: armed while G is held (the hold aims, no charge). */
  readonly fragArmed?: boolean;
  /**
   * Minimap blips in pilot-local space: `r` metres right, `f` metres ahead of
   * the pilot. The realm projects; the HUD only scales and clamps to the rim.
   */
  readonly blips?: readonly { r: number; f: number }[];
  /**
   * Perception state per dummy (`idle,alert,engage,search`), spawn order. No
   * pixel of this is drawn; the movement/perception probes read the hidden
   * mirror so they can assert on AI intent instead of guesswork.
   */
  readonly enemyStates?: string;
  /** Per-dummy kit and health ceiling ("assault:100,heavy:240"). */
  readonly enemyKits?: string;
  /** Per-dummy live health ("80/100"), zero for a corpse. */
  readonly enemyHealth?: string;
}

type Host = Pick<GameHost, 'uiRoot' | 'controlMode' | 'port' | 'presentationPort'>;

// Short by design: the full key reference lives in the pause menu, where it
// does not sit on top of the lower-left instrument panels.
const HINT =
  'WASD move · Space double jump · Ctrl slide · LMB fire · 1/2 or wheel swap · Q stim · G frag · X core · R reload · K skills · Esc menu';

/**
 * Presentation-realm HUD.
 *
 * The gameplay plugin runs in the Engine Worker and cannot touch the DOM, so all
 * state crosses the host MessagePort. Everything here is synchronous on purpose:
 * an await on a service that the host later replaces is exactly what produces
 * `INACTIVE_EFFECT` races on a plugin reload.
 */
export const hud: Plugin.Object<Record<string, never>> = {
  name: 'pilot-range/hud',
  inject: ['gameHost'],
  apply(ctx) {
    const host = ctx.gameHost as Host | undefined;
    if (host === undefined) throw new Error('pilot-range/hud requires the App-owned GameHost');
    const root = host.uiRoot;
    if (!root) throw new Error('pilot-range/hud requires GameHost.uiRoot');
    const document = root.ownerDocument;
    const view = document.defaultView;
    // Both ends are paired: HUD state arrives here, GM intents leave here.
    const port = host.presentationPort ?? host.port;

    const hostEl = document.createElement('div');
    hostEl.className = 'hud-root';
    // The host is not part of its own shadow tree, so its layout lives inline.
    hostEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    const shadow = hostEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = HUD_CSS;
    const wrapper = document.createElement('div');
    wrapper.className = 'hud';
    wrapper.innerHTML = HUD_HTML;
    shadow.append(style, wrapper);
    root.appendChild(hostEl);

    const part = <T extends HTMLElement>(name: string) =>
      shadow.querySelector<T>(`[data-part="${name}"]`);
    const speedNode = part('speed');
    const crosshairNode = part('crosshair');
    const recoilNode = part('recoil');
    const speedBar = part('speed-bar');
    const stateNode = part('state');
    const ammoNode = part('ammo');
    const ammoMaxNode = part('ammo-max');
    const ammoStatus = part('ammo-status');
    /**
     * One weapon frame: the live gun's icon, with the reserve tucked below as
     * a faint silhouette. Swapping swaps the two images between the frames.
     */
    const gunIconNode = part<HTMLImageElement>('weapon-icon');
    const ghostIconNode = part<HTMLImageElement>('weapon-ghost');
    const ghostKeyNode = part('weapon-ghost-key');
    const abUlt = part('ab-ult');
    const abUltVal = part('ab-ult-val');
    const abUltBar = part('ab-ult-bar');
    const abStim = part('ab-stim');
    const abStimVal = part('ab-stim-val');
    const abStimCharges = part('ab-stim-charges');
    const abFrag = part('ab-frag');
    const abFragVal = part('ab-frag-val');
    const abFragCharges = part('ab-frag-charges');
    /** Pilot-local radar. Gameplay sends metres right/ahead; this just draws. */
    const minimapCanvas = part<HTMLCanvasElement>('minimap');
    const mmCtx = minimapCanvas?.getContext('2d') ?? null;
    /** Machine-readable copy of the same blips, for the movement probes. */
    const blipsMirror = part('blips');
    /** Per-dummy perception state, same reason. */
    const enemyStatesMirror = part('enemy-states');
    const enemyKitsMirror = part('enemy-kits');
    const enemyHealthMirror = part('enemy-health');
    /**
     * Last weapon name pushed by the realm; the status line falls back to it.
     */
    let weaponLabel: string = WEAPON_LABELS.car;
    const jumpsNode = part('jumps');
    const posNode = part('pos');
    const hitNode = part('hit');
    const dmgNode = part('dmg');
    const shotDebugNode = part('shot-debug');
    const hpNode = part('hp');
    const killsNode = part('kills');
    const hurtNode = part('hurt');
    const hurtDirNode = part('hurtdir');
    const targetNode = part('target');
    const targetNameNode = part('target-name');
    const targetHpNode = part('target-hp');
    const targetBar = part('target-bar');
    const bannerNode = part('banner');
    // --- round: steady wave strip + the end-of-run card -------------------
    const waveNode = part('wave');
    const resultNode = part('result');
    const resultTitleNode = part('result-title');
    const resultSubNode = part('result-sub');
    /**
     * Last values the realm sent. The result card is a frozen snapshot: once
     * the round is over the realm stops incrementing, but re-rendering from the
     * latest message keeps the card correct even if it opens a frame late.
     */
    const roundStats = { wave: 0, waves: 0, kills: 0 };
    const showResult = (outcome: 'victory' | 'defeat' | null) => {
      if (!resultNode) return;
      if (!outcome) {
        resultNode.classList.remove('on');
        return;
      }
      resultNode.classList.add('on');
      resultNode.dataset.outcome = outcome;
      if (resultTitleNode) resultTitleNode.textContent = outcome === 'victory' ? 'VICTORY' : 'DEFEAT';
      if (resultSubNode) {
        const wave = roundStats.waves > 0 ? `WAVE ${Math.min(roundStats.wave, roundStats.waves)}/${roundStats.waves}` : '';
        const kills = `${roundStats.kills} KILL${roundStats.kills === 1 ? '' : 'S'}`;
        resultSubNode.textContent = outcome === 'victory' ? `${kills} · ALL WAVES CLEARED` : `${wave} · ${kills}`;
      }
    };
    const hintNode = part('hint');
    if (hintNode) hintNode.textContent = HINT;

    // ---------------------------------------------------------- game master
    const gmNode = part('gm');
    const gmEnemiesBtn = part<HTMLButtonElement>('gm-enemies');
    const gmAiBtn = part<HTMLButtonElement>('gm-enemy-ai');
    const gmPlayerDmgNode = part('gm-player-dmg');
    const gmPlayerHeadNode = part('gm-player-head');
    const gmEnemyDmgNode = part('gm-enemy-dmg');
    const gmEnemyHpNode = part('gm-enemy-hp');

    // Created before the player-config block: persist()/boot apply the saved
    // volume through it, so it has to exist first.
    const sfx = createSfx(view);
    const cleanups: (() => void)[] = [() => hostEl.remove(), () => sfx.dispose()];

    /** Mirror of the realm's live values; every HUD tick refreshes it. */
    const gmState = { enemies: true, enemyAi: false, playerDamage: 20, enemyDamage: 7, enemyHp: 100 };

    /**
     * Player config lives in the presentation realm (localStorage) and is
     * mirrored to the realm on every edit. XP itself is owned by gameplay and
     * arrives on the HUD tick; only settings and perk ranks are persisted here.
     */
    const STORAGE_KEY = 'pilot-range/player-config';
    let config: PlayerConfig = deserialise(view?.localStorage?.getItem(STORAGE_KEY) ?? null);
    /** Authoritative XP from the realm; the widget may never grant itself levels. */
    let realmXp = 0;
    const activePanel = (): 'skills' | 'settings' | 'pause' | null => {
      for (const name of ['skills', 'settings', 'pause'] as const) {
        if (part(name)?.classList.contains('on')) return name;
      }
      return null;
    };

    /**
     * A GM intent is a request, not an assignment: the realm clamps it, applies
     * it and echoes the result back on the next HUD tick. Keeping the rules on
     * that side means a stale panel can never write an illegal value.
     */
    const sendGm = (payload: Record<string, unknown>) => {
      try {
        port?.postMessage({ channel: GM_CHANNEL, ...payload });
      } catch {
        // The port can disappear during teardown; a lost command is harmless.
      }
    };

    let bannerTimer = 0;
    const showBanner = (text: string) => {
      if (!bannerNode) return;
      bannerNode.textContent = text;
      bannerNode.classList.add('on');
      if (bannerTimer) view?.clearTimeout(bannerTimer);
      bannerTimer = view?.setTimeout(() => bannerNode.classList.remove('on'), 1400) ?? 0;
    };

    /**
     * Radar painter. Blips arrive in pilot-local metres (right / ahead), so
     * the pilot wedge stays fixed pointing up and the disc rotates with the
     * camera — the same read the TTF2 radar gives while wall-running.
     */
    const drawMinimap = (blips: readonly { r: number; f: number }[]) => {
      if (!mmCtx) return;
      const size = 176;
      const c = size / 2;
      const rim = 78;
      const scale = 2; // pixels per metre -> ~39 m range
      mmCtx.clearRect(0, 0, size, size);
      mmCtx.strokeStyle = 'rgb(60 81 131 / 55%)';
      mmCtx.lineWidth = 1;
      for (const rad of [26, 52, rim]) {
        mmCtx.beginPath();
        mmCtx.arc(c, c, rad, 0, Math.PI * 2);
        mmCtx.stroke();
      }
      mmCtx.beginPath();
      mmCtx.moveTo(c, 6);
      mmCtx.lineTo(c, size - 6);
      mmCtx.moveTo(6, c);
      mmCtx.lineTo(size - 6, c);
      mmCtx.stroke();
      // Enemy diamonds, clamped to the rim so an out-of-range threat still
      // shows as a bearing without a distance read.
      mmCtx.fillStyle = '#ff5a3c';
      for (const b of blips) {
        let x = b.r * scale;
        let y = -b.f * scale;
        const len = Math.hypot(x, y);
        if (len > rim - 5) {
          x = (x / len) * (rim - 5);
          y = (y / len) * (rim - 5);
        }
        mmCtx.save();
        mmCtx.translate(c + x, c + y);
        mmCtx.rotate(Math.PI / 4);
        mmCtx.fillRect(-3.5, -3.5, 7, 7);
        mmCtx.restore();
      }
      // Pilot wedge, centre, always pointing up.
      mmCtx.fillStyle = 'rgb(240 250 245 / 92%)';
      mmCtx.beginPath();
      mmCtx.moveTo(c, c - 9);
      mmCtx.lineTo(c - 6, c + 7);
      mmCtx.lineTo(c, c + 3);
      mmCtx.lineTo(c + 6, c + 7);
      mmCtx.closePath();
      mmCtx.fill();
    };

    // ---- player config: settings, perks, pause ---------------------------
    const sendPlayer = (payload: Record<string, unknown> = {}) => {
      try {
        port?.postMessage({ channel: PLAYER_CHANNEL, config: config, ...payload });
      } catch {
        // Port can vanish during teardown; the last sent config still stands.
      }
    };

    const persist = () => {
      sfx.setVolume(config.settings.volume);
      try {
        view?.localStorage?.setItem(STORAGE_KEY, serialise(config));
      } catch {
        // Private mode / full quota: the config still works for this session.
      }
      sendPlayer();
      renderSkills();
      renderSettings();
    };

    /** Merge the realm's XP without letting the widget invent progression. */
    const withRealmXp = (next: PlayerConfig): PlayerConfig => ({ ...next, xp: realmXp });

    const rankLabel = (rank: number) =>
      rank === 0 ? 'LOCKED' : rank >= PERK_MAX_RANK ? 'MAX' : `${'◆'.repeat(rank)}${'◇'.repeat(PERK_MAX_RANK - rank)}`;

    /** What the current rank is actually worth, shown under the node. */
    const perkEffect = (id: PerkId, rank: number): string => {
      if (rank === 0) return PERKS[id].perRank;
      switch (id) {
        case 'fleetfoot': return `+${Math.round(0.08 * rank * 100)}% move speed`;
        case 'ironhide': return `+${20 * rank} max HP`;
        case 'deadeye': return `+${10 * rank}% damage`;
        case 'quickdraw': return `-${12 * rank}% reload`;
        case 'reflex': return `-${15 * rank}% recoil`;
        case 'overcharge': return `+${10 * rank}% air control`;
      }
    };

    function renderSkills(): void {
      const grid = part('sk-grid');
      const live = withRealmXp(config);
      const points = unspentPoints(live);
      const pts = part('sk-points');
      if (pts) pts.textContent = String(points);
      if (!grid) return;
      grid.textContent = '';
      for (const id of PERK_IDS) {
        const def = PERKS[id];
        const rank = live.ranks[id];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `sk-node${rank >= PERK_MAX_RANK ? ' maxed' : ''}`;
        btn.dataset.action = 'sk-point';
        btn.dataset.part = `sk-${id}`;
        btn.dataset.sid = id;
        btn.disabled = points === 0 || rank >= PERK_MAX_RANK;
        btn.innerHTML =
          `<div class="sk-icon">${id === 'deadeye' ? '◎' : id === 'ironhide' ? '▣' : id === 'fleetfoot' ? '➤' : id === 'quickdraw' ? '⏱' : id === 'reflex' ? '◇' : '⚡'}</div>` +
          `<div class="sk-name">${def.name}</div>` +
          `<div class="sk-rank">${rankLabel(rank)}</div>` +
          `<div class="sk-effect">${perkEffect(id, rank)}</div>`;
        btn.title = `${def.description} · ${perkEffect(id, rank)}`;
        grid.appendChild(btn);
      }
    }

    function renderSettings(): void {
      const s = config.settings;
      const bind = (key: 'sensitivity' | 'fov' | 'volume' | 'shake', nodeName: string, valueName: string, fmt: (v: number) => string) => {
        const input = part<HTMLInputElement>(nodeName);
        const label = part(valueName);
        const limit = SETTINGS_LIMITS[key];
        if (input) {
          input.min = String(limit.min);
          input.max = String(limit.max);
          input.step = String(limit.step);
          input.value = String(s[key]);
        }
        if (label) label.textContent = fmt(s[key]);
      };
      bind('sensitivity', 'set-sens', 'set-sens-val', (v) => v.toFixed(4));
      bind('fov', 'set-fov', 'set-fov-val', (v) => `${Math.round(v)}°`);
      bind('volume', 'set-vol', 'set-vol-val', (v) => (v <= 0 ? 'MUTE' : `${Math.round(v * 100)}%`));
      bind('shake', 'set-shake', 'set-shake-val', (v) => `${Math.round(v * 100)}%`);
      const colors = part('set-colors');
      if (colors) {
        colors.textContent = '';
        for (const hex of CROSSHAIR_COLOURS) {
          const b = document.createElement('button');
          b.type = 'button';
          b.dataset.action = 'set-color';
          b.dataset.color = hex;
          b.style.background = hex;
          b.classList.toggle('sel', hex === s.crosshair);
          b.title = hex;
          colors.appendChild(b);
        }
      }
      // Crosshair colour is presentation-only; apply it immediately.
      const cross = root?.querySelector('.crosshair') as HTMLElement | null;
      cross?.style.setProperty('--ch-color', s.crosshair);
    }

    /** Show one modal (or none) and tell the realm to stop taking input. */
    const showPanel = (name: 'skills' | 'settings' | 'pause' | null) => {
      for (const key of ['skills', 'settings', 'pause'] as const) {
        part(key)?.classList.toggle('on', key === name);
      }
      if (name === 'skills') renderSkills();
      if (name === 'settings') renderSettings();
      try {
        port?.postMessage({ channel: PLAYER_CHANNEL, paused: name !== null });
      } catch {
        // Ignore teardown races, same as sendPlayer.
      }
    };

    /**
     * Opening the panel hands the number row over to it (1 = enemies, 2 =
     * respawn). The realm is told explicitly rather than relying on the event
     * being swallowed here: the HUD listener lives on `document` while the
     * engine reads keys outside the DOM, so `preventDefault` cannot keep the
     * digit away from the weapon slots. Both sides apply the same rule instead.
     */
    const toggleGm = () => {
      const open = gmNode?.classList.toggle('on') === true;
      sendGm({ panelOpen: open });
    };
    const gmOpen = () => gmNode?.classList.contains('on') === true;

    /** Same actions for the panel buttons and the hotkeys. */
    const runGmAction = (action: string | undefined): boolean => {
      switch (action) {
        case 'gm-enemies':
          sendGm({ enemies: !gmState.enemies });
          showBanner(gmState.enemies ? 'ENEMIES OFF' : 'ENEMIES ON');
          return true;
        case 'gm-enemy-ai':
          sendGm({ enemyAi: !gmState.enemyAi });
          showBanner(gmState.enemyAi ? 'ENEMY AI OFF' : 'ENEMY AI ON');
          return true;
        case 'gm-player-up':
          sendGm({ step: 'playerDamage', direction: 1 });
          return true;
        case 'gm-player-down':
          sendGm({ step: 'playerDamage', direction: -1 });
          return true;
        case 'gm-enemy-up':
          sendGm({ step: 'enemyDamage', direction: 1 });
          return true;
        case 'gm-enemy-down':
          sendGm({ step: 'enemyDamage', direction: -1 });
          return true;
        case 'gm-hp-up':
          sendGm({ step: 'enemyHp', direction: 1 });
          return true;
        case 'gm-hp-down':
          sendGm({ step: 'enemyHp', direction: -1 });
          return true;
        case 'gm-respawn':
          sendGm({ action: 'respawn' });
          return true;
        case 'gm-revive':
          sendGm({ action: 'revive' });
          showBanner('DUMMIES REVIVED');
          return true;
        case 'gm-reset':
          sendGm({ action: 'reset' });
          showBanner('GM RESET');
          return true;
        default:
          return false;
      }
    };

    const toggleFullscreen = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        // A refused fullscreen request is recoverable: the game keeps running.
      }
    };

    const onButton = (event: Event) => {
      const target = event.target as HTMLElement | null;
      const action = target?.dataset.action;
      if (action === 'fullscreen') {
        void toggleFullscreen();
        return;
      }
      // --- player panels ---
      if (action === 'close-panel' || action === 'pause-resume') {
        showPanel(null);
        return;
      }
      if (action === 'pause-skills') { showPanel('skills'); return; }
      if (action === 'retry') {
        // Retry is a round restart, not a range restart: the realm resets the
        // wave table, vitals and kills, then puts wave 1 back on the floor.
        try { port?.postMessage({ channel: GM_CHANNEL, action: 'retry' }); } catch { /* teardown */ }
        showResult(null);
        return;
      }
      if (action === 'pause-settings') { showPanel('settings'); return; }
      if (action === 'pause-restart') {
        // A full restart is more than a GM reset: it restores the pilot, the
        // range and progression. The realm owns a dedicated action for it.
        try { port?.postMessage({ channel: GM_CHANNEL, action: 'restart' }); } catch { /* teardown */ }
        showPanel(null);
        return;
      }
      if (action === 'sk-point') {
        const id = target?.dataset.sid as PerkId | undefined;
        if (id) {
          config = withRealmXp(spendPoint(config, id));
          persist();
        }
        return;
      }
      if (action === 'sk-reset') {
        config = withRealmXp(resetPerks(config));
        persist();
        return;
      }
      if (action === 'set-color') {
        const color = target?.dataset.color;
        if (color && CROSSHAIR_COLOURS.includes(color)) {
          config = withRealmXp({ ...config, settings: { ...config.settings, crosshair: color } });
          persist();
        }
        return;
      }
      if (action === 'set-reset') {
        config = withRealmXp({ ...DEFAULT_CONFIG, xp: realmXp });
        persist();
        return;
      }
      runGmAction(action);
    };

    // Sliders fire continuously: update config + realm live, throttle storage.
    const onSlider = (event: Event) => {
      const input = event.target as HTMLInputElement | null;
      const key = input?.dataset.part?.replace('set-', '') as 'sensitivity' | 'fov' | 'volume' | 'shake' | undefined;
      if (!key || !input) return;
      const value = Number(input.value);
      const limit = SETTINGS_LIMITS[key];
      if (!Number.isFinite(value) || value < limit.min || value > limit.max) return;
      config = withRealmXp({ ...config, settings: { ...config.settings, [key]: value } });
      if (key === 'volume') sfx.setVolume(value);
      // Sliders must persist too, or a reload silently restores the old FOV.
      try {
        view?.localStorage?.setItem(STORAGE_KEY, serialise(config));
      } catch { /* private mode: session-only config */ }
      sendPlayer();
      const fmt = key === 'sensitivity' ? (v: number) => v.toFixed(4)
        : key === 'fov' ? (v: number) => `${Math.round(v)}°`
        : key === 'volume' ? (v: number) => (v <= 0 ? 'MUTE' : `${Math.round(v * 100)}%`)
        : (v: number) => `${Math.round(v * 100)}%`;
      const label = part(`set-${key}-val`);
      if (label) label.textContent = fmt(value);
      const cross = root?.querySelector('.crosshair') as HTMLElement | null;
      cross?.style.setProperty('--ch-color', config.settings.crosshair);
    };
    for (const key of ['sensitivity', 'fov', 'volume', 'shake'] as const) {
      const input = part<HTMLInputElement>(`set-${key}`);
      input?.addEventListener('input', onSlider);
      cleanups.push(() => input?.removeEventListener('input', onSlider));
    }
    // Push the saved config to the realm once at boot and paint both panels.
    // Volume is presentation-only: apply it straight to the audio bus.
    sfx.setVolume(config.settings.volume);
    renderSkills();
    renderSettings();
    sendPlayer();
    shadow.addEventListener('click', onButton);
    cleanups.push(() => shadow.removeEventListener('click', onButton));

    /**
     * GM hotkeys. The panel has to be open first (F1), so a stray digit during
     * a run can never respawn the pilot or silence the range by accident.
     */
    const GM_KEYS: Record<string, string> = {
      Digit1: 'gm-enemies',
      Digit4: 'gm-enemy-ai',
      Digit2: 'gm-respawn',
      Digit3: 'gm-revive',
      Digit0: 'gm-reset',
      BracketLeft: 'gm-player-down',
      BracketRight: 'gm-player-up',
      Comma: 'gm-enemy-down',
      Period: 'gm-enemy-up',
      Minus: 'gm-hp-down',
      Equal: 'gm-hp-up',
    };

    const onKey = (event: KeyboardEvent) => {
      // Modals own the keyboard while open. Escape closes the topmost one;
      // K / O switch between skills and options from anywhere.
      if (event.code === 'Escape' && !event.repeat) {
        event.preventDefault();
        // Escape closes the topmost panel, or opens the pause menu when the
        // HUD is clean.
        showPanel(activePanel() === null ? 'pause' : null);
        return;
      }
      if (event.code === 'KeyK' && !event.repeat) {
        event.preventDefault();
        showPanel(activePanel() === 'skills' ? null : 'skills');
        return;
      }
      if (event.code === 'KeyO' && !event.repeat) {
        event.preventDefault();
        showPanel(activePanel() === 'settings' ? null : 'settings');
        return;
      }
      if (activePanel() !== null) return;
      if (event.code === 'KeyF' && !event.repeat) void toggleFullscreen();
      if (event.code === 'F1' && !event.repeat) {
        // The browser would otherwise open its own help page.
        event.preventDefault();
        toggleGm();
        return;
      }
      if (event.repeat || !gmOpen()) return;
      const action = GM_KEYS[event.code];
      if (action === undefined) return;
      event.preventDefault();
      runGmAction(action);
    };
    document.addEventListener('keydown', onKey);
    cleanups.push(() => document.removeEventListener('keydown', onKey));

    // Browsers only start audio inside a gesture; the click that takes control counts.
    const unlockAudio = () => sfx.resume();
    document.addEventListener('pointerdown', unlockAudio, { capture: true });
    cleanups.push(() => document.removeEventListener('pointerdown', unlockAudio, { capture: true }));

    let hitTimer = 0;

    // ------------------------------------------------------- damage numbers
    // One DOM node per landed round. The label lives and dies entirely in CSS
    // (`.pop > span` animation) and these timers only reap the node, so a
    // dropped frame or a hidden tab can never strand a number on screen.
    const popLayer = part('pops');
    const POP_LIMIT = 24;
    const POP_LIFE_MS = 920;
    const popTimers = new Set<number>();

    const spawnPop = (pop: DamagePopEvent) => {
      if (!popLayer) return;
      while (popLayer.childElementCount >= POP_LIMIT) popLayer.firstElementChild?.remove();
      const el = document.createElement('div');
      el.className = pop.head ? 'pop head' : 'pop';
      el.dataset.popId = String(pop.id);
      el.style.left = `${pop.x.toFixed(2)}%`;
      el.style.top = `${pop.y.toFixed(2)}%`;
      const label = document.createElement('span');
      label.textContent = String(Math.round(pop.value));
      // Per-pop drift: a burst reads as a spray of numbers rather than one
      // label retriggering in the same spot. The rise varies too, otherwise a
      // held trigger stacks five identical labels into one illegible column.
      label.style.setProperty('--pop-dx', `${((Math.random() * 2 - 1) * 30).toFixed(1)}px`);
      label.style.setProperty('--pop-dy', `${((Math.random() * 2 - 1) * 14).toFixed(1)}px`);
      label.style.setProperty('--pop-rise', `${(44 + Math.random() * 22).toFixed(1)}px`);
      el.append(label);
      popLayer.append(el);
      let timer: number | undefined;
      timer = view?.setTimeout(() => {
        if (timer !== undefined) popTimers.delete(timer);
        el.remove();
      }, POP_LIFE_MS);
      if (timer !== undefined) popTimers.add(timer);
    };

    const applyMessage = (message: HudMessage) => {
      if (message.speed !== undefined && speedNode) speedNode.textContent = message.speed.toFixed(1);
      if (message.speed !== undefined && speedBar) {
        speedBar.style.width = `${Math.min(100, (message.speed / 15) * 100).toFixed(1)}%`;
      }
      if (message.state !== undefined && stateNode) {
        stateNode.textContent = `${message.state.toUpperCase()}${message.sprint ? ' \u00b7 RUN' : ''}`;
        stateNode.className = `state ${message.state}`;
      }
      if (message.magazine !== undefined && ammoMaxNode) {
        ammoMaxNode.textContent = `| ${message.magazine}`;
      }
      if (message.ammo !== undefined && ammoNode) {
        ammoNode.textContent = String(message.ammo);
        // Danger colour is a *fraction* of this weapon's magazine, not a fixed
        // round count: the Wingman holds six, so an absolute `<= 6` painted a
        // full pistol red. A quarter of the mag (min 1 round) is the same
        // "you are about to run dry" read on a 6-round and a 30-round gun.
        const magSize = message.magazine ?? message.ammo;
        const low = Math.max(1, Math.ceil(magSize * 0.25));
        ammoNode.classList.toggle('low', message.ammo <= low);
      }
      if (message.weapon !== undefined) {
        // The frame and the count move together: a swap that changed only one
        // of them would show a pistol silhouette next to a 30-round magazine.
        const reserve = message.weapon === 'car' ? 'wingman' : 'car';
        if (gunIconNode && gunIconNode.getAttribute('src') !== WEAPON_ICONS[message.weapon]) {
          gunIconNode.setAttribute('src', WEAPON_ICONS[message.weapon]);
          gunIconNode.setAttribute('alt', WEAPON_LABELS[message.weapon]);
        }
        if (ghostIconNode && ghostIconNode.getAttribute('src') !== WEAPON_ICONS[reserve]) {
          ghostIconNode.setAttribute('src', WEAPON_ICONS[reserve]);
          ghostIconNode.setAttribute('alt', WEAPON_LABELS[reserve]);
        }
        if (ghostKeyNode) {
          ghostKeyNode.textContent = reserve === 'car' ? '1' : '2';
        }
        weaponLabel = WEAPON_LABELS[message.weapon];
        // The reticle is part of the weapon, not decoration: a ring reads as
        // "one accurate shot" and ticks as "keep the cone down". Swapping the
        // gun must swap the sight in the same frame as the ammo count.
        if (crosshairNode) crosshairNode.dataset.weapon = message.weapon;
      }
      if (ammoStatus) {
        if (message.reloading === true) ammoStatus.textContent = 'RELOADING';
        else if ((message.drawTime ?? 0) > 0) ammoStatus.textContent = 'DRAWING';
        else ammoStatus.textContent = weaponLabel;
      }
      // Jump count lives in the movement panel (bottom left): the bottom right
      // corner is the weapon display.
      if (jumpsNode) {
        jumpsNode.textContent =
          message.jumps === 1 ? '1 JUMP' : message.jumps === 2 ? '2 JUMPS' : '';
      }
      if (posNode && (message.posY !== undefined || message.posZ !== undefined)) {
        const evade = message.evade === undefined ? '' : ` · ev ${message.evade.toFixed(2)}`;
        const hdg = message.hdg === undefined ? '' : ` · hdg ${message.hdg}`;
        const fov = message.fov === undefined ? '' : ` · fov ${message.fov.toFixed(1)}`;
        posNode.textContent = `x ${message.posX?.toFixed(2) ?? '-'} · y ${message.posY?.toFixed(2) ?? '-'} · z ${message.posZ?.toFixed(2) ?? '-'}${evade}${hdg}${fov}`;
      }
      if (message.banner !== undefined) showBanner(message.banner);
      // ---- round: steady strip + result card ------------------------------
      if (message.roundWave !== undefined) roundStats.wave = message.roundWave;
      if (message.roundWaves !== undefined) roundStats.waves = message.roundWaves;
      if (message.kills !== undefined) roundStats.kills = message.kills;
      if (message.wave !== undefined && waveNode) {
        waveNode.textContent = message.wave;
        waveNode.classList.toggle('on', message.wave !== '');
      }
      if (message.roundResult !== undefined) showResult(message.roundResult);
      // Bloom -> crosshair gap. The angle is a fraction of the half-FOV, so the
      // gap in pixels is the same cone the bullet is drawn from: a 1.5 deg
      // spray cone is a 1.5 deg wide crosshair at any resolution.
      if (crosshairNode && message.spread !== undefined) {
        const halfFov = (BASE_FOV_DEG / 2) * (Math.PI / 180);
        const viewport = view?.innerHeight ?? 720;
        const gap = Math.min(48, Math.tan((message.spread * Math.PI) / 180) / Math.tan(halfFov) * (viewport / 2));
        crosshairNode.style.setProperty('--ch-spread', `${gap.toFixed(1)}px`);
      }
      if (recoilNode && message.recoilUp !== undefined) {
        recoilNode.textContent = `up=${message.recoilUp.toFixed(2)} side=${message.recoilSide?.toFixed(2) ?? '-'} sp=${message.spread?.toFixed(2) ?? '-'} view=${message.recoilViewUp?.toFixed(2) ?? '-'}`;
      }
      if (message.hit === true && hitNode) {
        hitNode.classList.add('on');
        hitNode.classList.toggle('head', message.hitHead === true);
        if (hitTimer) view?.clearTimeout(hitTimer);
        hitTimer = view?.setTimeout(() => {
          hitNode.classList.remove('on');
          hitNode.classList.remove('head');
        }, 120) ?? 0;
      }
      // The visible popup is the transient `pops` event below; this node only
      // mirrors the last value for probes that read it out of the shadow root.
      if (message.dmg !== undefined && dmgNode && message.dmg > 0) {
        dmgNode.textContent = `${message.dmgZone === 'head' ? 'HEAD ' : ''}-${message.dmg}`;
      }
      // Invisible probe mirrors: vitals and kills have no visible UI, but the
      // headless regressions still read them out of the shadow root.
      if (message.hp !== undefined && hpNode) {
        hpNode.textContent = String(message.hp);
      }
      if (message.shotDebug !== undefined && shotDebugNode) {
        shotDebugNode.textContent = message.shotDebug;
      }
      if (message.kills !== undefined && killsNode) {
        killsNode.textContent = message.kills > 0 ? String(message.kills) : '';
      }
      // ---- abilities (TTF2 pilot corner) -----------------------------------
      if (message.ult !== undefined && abUltVal) {
        const pct = Math.max(0, Math.min(100, message.ult));
        const left = message.ultLeft ?? 0;
        const active = left > 0;
        abUltVal.textContent = active ? `${left.toFixed(1)}s` : pct >= 100 ? 'READY' : `${pct}%`;
        abUlt?.classList.toggle('active', active);
        abUlt?.classList.toggle('ready', !active && pct >= 100);
        if (abUltBar) abUltBar.style.width = `${pct}%`;
      }
      if (message.stimCd !== undefined && abStimVal) {
        const active = (message.stim ?? 0) > 0;
        abStimVal.textContent = active
          ? `${(message.stim ?? 0).toFixed(1)}s`
          : message.stimCd > 0
            ? `${Math.ceil(message.stimCd)}s`
            : 'READY';
        abStim?.classList.toggle('active', active);
        abStim?.classList.toggle('ready', !active && message.stimCd === 0);
        // The charge bar is the visible readout: bright while the tactical is
        // available, dimmed while it runs or cools down.
        abStimCharges?.classList.toggle('cooling', active || message.stimCd > 0);
      }
      if (message.frags !== undefined) {
        const frags = Math.max(0, message.frags);
        if (abFragVal) abFragVal.textContent = String(frags);
        abFrag?.classList.toggle('empty', frags === 0);
        if (abFragCharges) {
          // One segment per grenade, draining from the top down: carried
          // charges keep the bottom segments full. The segment just above the
          // lit block is the one on the regeneration clock, so it fills from
          // the bottom up with `--fill` instead of popping back at 100%.
          const bars = [...abFragCharges.querySelectorAll('i')];
          const total = bars.length;
          const regen = Math.max(0, Math.min(1, message.fragRegen ?? 1));
          bars.forEach((bar, i) => {
            const carried = i >= total - frags;
            const charging = i === total - frags - 1;
            const fill = carried ? 100 : charging ? Math.round(regen * 100) : 0;
            bar.style.setProperty('--fill', `${fill}%`);
            // Readable in a probe: a single number instead of computed styles.
            bar.dataset.fill = String(fill);
          });
        }
      }
      if (message.fragArmed !== undefined && abFrag) {
        // While G is held the tile lights up; the hold aims, it never charges.
        abFrag.classList.toggle('armed', message.fragArmed);
      }
      // ---- minimap: pilot-local metres onto a rotating radar disc ----------
      if (message.blips !== undefined) {
        drawMinimap(message.blips);
        if (blipsMirror) {
          blipsMirror.textContent = message.blips
            .map((b) => `${b.r.toFixed(2)},${b.f.toFixed(2)}`)
            .join(';');
        }
      }
      if (message.enemyStates !== undefined && enemyStatesMirror) {
        enemyStatesMirror.textContent = message.enemyStates;
      }
      if (message.enemyKits !== undefined && enemyKitsMirror) {
        enemyKitsMirror.textContent = message.enemyKits;
      }
      if (message.enemyHealth !== undefined && enemyHealthMirror) {
        enemyHealthMirror.textContent = message.enemyHealth;
      }
      // The realm owns XP (earned by kills). The HUD never displays XP or a
      // rank any more; the value is still mirrored here so the skills panel
      // shows authoritative skill points and the widget cannot grant itself
      // progression by editing local storage.
      if (message.xp !== undefined) {
        const xp = Math.max(0, message.xp);
        if (xp !== realmXp) {
          realmXp = xp;
          if (activePanel() === 'skills') renderSkills();
        }
      }
      if (message.hurt !== undefined && hurtNode) {
        hurtNode.classList.toggle('on', message.hurt);
      }
      if (message.hurt !== undefined && hurtDirNode) {
        if (message.hurtDir !== undefined) {
          hurtDirNode.style.transform = `rotate(${message.hurtDir}deg)`;
        }
        hurtDirNode.classList.toggle('on', message.hurt);
      }
      if (message.targetName !== undefined && targetNode) {
        const on = message.targetName !== '';
        targetNode.classList.toggle('on', on);
        if (on) {
          if (targetNameNode) targetNameNode.textContent = message.targetName;
          if (targetHpNode) {
            targetHpNode.textContent = `${message.targetHp ?? 0} / ${message.targetMax ?? 100}`;
          }
          if (targetBar) {
            const max = message.targetMax !== undefined && message.targetMax > 0 ? message.targetMax : 100;
            const ratio = Math.max(0, Math.min(1, (message.targetHp ?? 0) / max));
            targetBar.style.width = `${ratio * 100}%`;
          }
          targetNode.classList.toggle('zone-head', message.targetZone === 'head');
        }
      }
      // GM panel mirrors the live values. Rendering from the echo (instead of
      // from what was clicked) keeps the numbers honest after a clamp.
      if (message.gmEnemies !== undefined) {
        gmState.enemies = message.gmEnemies;
        if (gmEnemiesBtn) {
          gmEnemiesBtn.textContent = message.gmEnemies ? 'ON' : 'OFF';
          gmEnemiesBtn.classList.toggle('on', message.gmEnemies);
          gmEnemiesBtn.classList.toggle('off', !message.gmEnemies);
        }
      }
      if (message.gmEnemyAi !== undefined) {
        gmState.enemyAi = message.gmEnemyAi;
        if (gmAiBtn) {
          gmAiBtn.textContent = message.gmEnemyAi ? 'ON' : 'OFF';
          gmAiBtn.classList.toggle('on', message.gmEnemyAi);
          gmAiBtn.classList.toggle('off', !message.gmEnemyAi);
        }
      }
      if (message.gmPlayerDamage !== undefined) {
        gmState.playerDamage = message.gmPlayerDamage;
        if (gmPlayerDmgNode) gmPlayerDmgNode.textContent = String(message.gmPlayerDamage);
        if (gmPlayerHeadNode) {
          const head = message.gmPlayerDamage * 1.5;
          gmPlayerHeadNode.textContent = `/ ${Number.isInteger(head) ? head : head.toFixed(1)} head`;
        }
      }
      if (message.gmEnemyDamage !== undefined) {
        gmState.enemyDamage = message.gmEnemyDamage;
        if (gmEnemyDmgNode) gmEnemyDmgNode.textContent = String(message.gmEnemyDamage);
      }
      if (message.gmEnemyHp !== undefined) {
        gmState.enemyHp = message.gmEnemyHp;
        if (gmEnemyHpNode) gmEnemyHpNode.textContent = String(message.gmEnemyHp);
      }
    };

    const onMessage = (event: MessageEvent) => {
      const data = event.data as HudMessage | null;
      if (!data || data.channel !== HUD_CHANNEL) return;
      if (data.command === 'fullscreen') {
        void toggleFullscreen();
        return;
      }
      if (data.sfx !== undefined) {
        sfx.play(
          data.sfx,
          data.sfxPan === undefined && data.sfxGain === undefined
            ? undefined
            : { pan: data.sfxPan, gain: data.sfxGain },
        );
      }
      if (data.pops !== undefined) {
        for (const pop of data.pops) spawnPop(pop);
      }
      applyMessage(data);
    };
    port?.addEventListener('message', onMessage);
    port?.start?.();
    cleanups.push(() => port?.removeEventListener('message', onMessage));

    // Pointer-lock state drives the "click to take control" prompt. The DOM lock
    // element is the authoritative signal here; the host control mode is a
    // second, host-owned projection that can lag a frame.
    const syncLock = () => hostEl.classList.toggle('locked', document.pointerLockElement !== null);
    syncLock();
    document.addEventListener('pointerlockchange', syncLock);
    cleanups.push(() => document.removeEventListener('pointerlockchange', syncLock));

    const teardown = () => {
      if (hitTimer) view?.clearTimeout(hitTimer);
      if (bannerTimer) view?.clearTimeout(bannerTimer);
      for (const timer of popTimers) view?.clearTimeout(timer);
      popTimers.clear();
      for (const cleanup of cleanups.reverse()) {
        try {
          cleanup();
        } catch {
          // Teardown of one HUD resource must not block the others.
        }
      }
    };

    // Mounting the HUD can make the host replace its uiRoot, which reloads this
    // plugin's fiber while apply is still running. Registering an effect on an
    // already-inactive context throws `INACTIVE_EFFECT` and takes the whole app
    // down at startup, so the cleanup has to survive losing that race.
    try {
      ctx.effect(() => teardown, 'pilot-range/hud');
    } catch {
      teardown();
    }
  },
};

export default definePack({
  // 0.5.0 source-only bootstrap must discover this pack's plugins without
  // a cooked read; without this flag the build reports missingPlugin for the
  // pack's own GUID.
  plugins: true,
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.ui,
  name: 'Pilot Range / HUD',
  build: () => ok({
    'plugin/host': {
      kind: 'plugin',
      module: { specifier: './ui.pack.ts', export: 'hud' },
    },
  }),
});
