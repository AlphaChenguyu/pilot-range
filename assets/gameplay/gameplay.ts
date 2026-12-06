import type { GameProjectionValue } from '@forgeax/engine/app';
import type { EntityHandle } from '@forgeax/engine/ecs';
import {
  FixedTime,
  FixedUpdate,
  Time,
  Update,
} from '@forgeax/engine/ecs';
import { FRAME_START_SCAN_SYSTEM_NAME, INPUT_SNAPSHOT_RESOURCE_KEY, type InputSnapshot } from '@forgeax/engine/input';
import { quat, vec3, type Quat } from '@forgeax/engine/math';
import {
  NAVIGATION_FOLLOW_SYSTEM,
  NavigationAgent,
  NavigationAgentStatus,
  navigationFollowSystem,
  setNavigationPath,
} from '@forgeax/engine/navigation';
import { CharacterController, Collider, type PhysicsWorld } from '@forgeax/engine/physics';
import type { Plugin } from '@forgeax/engine/plugin';
import { Camera, MeshFilter, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import {
  DEFAULT_CONFIG,
  PLAYER_CHANNEL,
  XP_PER_KILL,
  bonusesOf,
  levelFor,
  sanitiseConfig,
  type PlayerConfig,
} from './player-config.ts';
import { PROPAGATE_TRANSFORMS_SYSTEM, ChildOf, Name, Transform, worldInstantiateScene } from '@forgeax/engine/scene';
import {
  AnimationPlayer,
  AnimationTargetId,
  bindAnimationTargets,
  deriveAnimationTargetId,
  advanceAnimationPlayer,

} from '@forgeax/engine/animation';
import { Skin, resolveSkinJoints } from '@forgeax/engine/skinning';
import {
  ARENA_HALF,
  EYE_HEIGHT,
  PLAYER_RADIUS,
  PLAYER_SPAWN,
  probeWall,
  raycastLevel,
  SLIDE_EYE_HEIGHT,
  SLIDE_HALF_HEIGHT,
  STAGING_GATE_Z,
  STAND_HALF_HEIGHT,
} from './level.ts';
import {
  AIM_LAG_MAX,
  AIM_LAG_MIN,
  ENEMY_EYE_HEIGHT,
  ENEMY_KITS,
  ENEMY_SPAWNS,
  SANDBOX_ENEMY_COUNT,
  PLAYER_MAX_HP,
  accuracyForLag,
  aimSpread,
  angleDelta,
  applyDamage,
  enemyMuzzle,
  enemySightAt,
  lagFactor,
  leadError,
  pilotSamples,
  postureFactor,
  raycastEnemy,
  sampleTrack,
  sightClear,
  turnToward,
  type EnemyKit,
  type HitZone,
  type PilotMobility,
  type PilotTrackPoint,
} from './combat.ts';
import {
  RECOIL_REST,
  bloomOffset,
  kickRecoil,
  recoilDegrees,
  recoverRecoil,
  smoothRecoilView,
  type RecoilState,
} from './recoil.ts';
import {
  WEAPONS,
  WEAPON_ORDER,
  activeAmmo,
  activeSpec,
  consumeRound,
  createArsenal,
  cycleWeapon,
  isWeaponId,
  refill,
  roundDamage,
  switchWeapon,
  type Arsenal,
  type WeaponId,
  type WeaponSpec,
} from './weapons.ts';
import {
  IDLE_STATE,
  MOVE,
  horizontalSpeed,
  stepMovement,
  type MoveIntent,
  type MoveState,
} from './movement.ts';
import { createLookGuard, guardLook } from './look.ts';
import { projectToScreen, viewBasis } from './damage-pop.ts';
import { approachFov, targetFov } from './fov.ts';
import { GM_CHANNEL, GM_DEFAULTS, clampGm, headDamageFor, stepGm, type GmState } from './gm.ts';
import {
  isRoundOver,
  onPlayerDown,
  onWaveCleared,
  sandboxRound,
  startRound,
  tickGap,
  WAVE_COUNTS,
  waveLabel,
  waveSize,
  waveSpawnStart,
  type RoundState,
} from './round.ts';
import { resolveSceneEntity, resolveSceneKey, type FpsScene, type SceneKey } from './scene-refs.ts';
import { pointSegmentDistance, tracerSpan } from './tracer.ts';
import {
  buildNavSurface,
  findPath,
  isWalkable,
  nearestWalkable,
  type NavSurface,
  type NavPoint,
} from './nav.ts';
import { acquireTime, inViewCone, visibilityScore } from './perceive.ts';
import { desiredFacing } from './facing.ts';
import { resolveShot } from './shoot.ts';

const LOOK_SENSITIVITY = 0.0022;
const MAX_PITCH = (86 * Math.PI) / 180;
const EYE_OFFSET_STAND = 0.72;
const EYE_OFFSET_SLIDE = 0.24;
const BASE_FOV = 1.28;
/**
 * Third-person rig (V toggles). The lens pulls back along the horizontal look
 * vector and rises a little, so the pilot lands low-centre in frame and the
 * reticle keeps meaning "where the gun points". `BACK` is the free-air length;
 * a level raycast shortens it against walls so the camera never ends up inside
 * geometry.
 */
const THIRD_PERSON_BACK = 3.6;
/**
 * Above eye height now. The hand-built T-pose mesh needed a low lens because
 * it was authored in centimetres with an extra 0.01; the instantiated glTF
 * keeps its own metre-scale transforms, so the pilot needs the normal
 * over-the-shoulder height to clear the bottom HUD band.
 */
const THIRD_PERSON_UP = -0.35;
const THIRD_PERSON_MIN = 1.2;
const THIRD_PERSON_CLEARANCE = 0.12;
/**
 * Authored worldmodel transform (mirrors scene.pack.ts). A `Transform` write
 * replaces the whole row, so every third-person aim update has to resend pos
 * and scale or the pilot snaps to unit scale.
 */
const PILOT_BODY_LOCAL_POS = [0, -0.93, 0.18] as const;
const PILOT_BODY_SCALE = [0.01, 0.01, 0.01] as const;
const PILOT_BODY_BASE_QUAT = [-0.7071067811865476, 0, 0, 0.7071067811865476] as const;
/**
 * The instantiated glTF keeps its own authored transforms (metre scale), so the
 * synthetic instance root must NOT re-apply the 0.01 the hand-built mesh needed.
 */
const PILOT_RIG_SCALE = [1, 1, 1] as const;
/**
 * Identity rotation. The hand-built mesh needed -90° about X to lift a Z-up
 * vertex set into Y-up, but glTF is Y-up by spec and the instanced scene keeps
 * its own orientation — applying that rotation again lays the pilot face-down
 * on the floor.
 */
const PILOT_RIG_BASE_QUAT = [0, 0, 0, 1] as const;
const MUZZLE_FLASH_TIME = 0.06;
const IMPACT_TIME = 0.22;
// Weapon timing, magazine size, damage and rest pose all live in
// gameplay/weapons.ts: this realm only reads the active weapon's spec.
/** HUD stream rate; the presentation realm only needs ~12 updates per second. */
const HUD_INTERVAL = 1 / 12;
const HUD_CHANNEL = 'pilot/hud';
/** Anything below this is out of the arena: redeploy instead of falling forever. */
const FALL_LIMIT = -4;

// ---- target dummies ------------------------------------------------------
/** Beyond this a dummy holds fire: the range is 36 m across, so this covers it. */
const ENEMY_RANGE = 42;
// ---- enemy AI -------------------------------------------------------------
/** Rounds per burst now comes from the kit (`ENEMY_KITS`); cadence from the weapon. */
/** Re-aim pause between bursts, seconds. */
const ENEMY_BURST_PAUSE_MIN = 1.1;
const ENEMY_BURST_PAUSE_MAX = 1.9;
/** Reaction beat between first sighting and the first round of a fight. */
const ENEMY_ALERT_TIME = 0.35;
/**
 * Perception cone: 120 degrees wide, 70 tall. A pilot behind a dummy is
 * invisible until the body turns — that is what makes flanking work, and it is
 * why the turret turn rate matters.
 */
const ENEMY_FOV_HALF_H = 1.05;
const ENEMY_FOV_HALF_V = 0.61;
/** Nothing is spotted past this, however clear the line of sight. */
const ENEMY_SIGHT_RANGE = 45;
/**
 * Hearing. A noise is a lead, not a sighting: it wakes the body, points it at
 * the sound and sends it to investigate. Radii differ by how loud the event is.
 */
const HEAR_FIRE_RADIUS = 30;
const HEAR_BOOM_RADIUS = 40;
const HEAR_LAND_RADIUS = 14;
/**
 * Footsteps. Movement is the pilot's loudest tell and the only one that fires
 * continuously, so the radii sit under the gunshot: running carries 11 m, a
 * wall run 15 m (boots scraping a wall carry), a slide 13 m. Crouch-walking and
 * standing still are silent — that is the price of moving fast.
 */
const HEAR_RUN_RADIUS = 11;
const HEAR_WALLRUN_RADIUS = 15;
const HEAR_SLIDE_RADIUS = 13;
/**
 * Squad comms range: a body with eyes on the pilot tells everyone this close.
 * Small enough that two ends of the range are separate fights, big enough that
 * the pair on the west wall reinforces each other.
 */
const ENEMY_SHARE_RADIUS = 15;
/** How long the engage state tolerates a target it cannot see. */
const ENEMY_LOSE_TIME = 1.2;
/** How long search walks the last known position before standing down. */
const ENEMY_SEARCH_TIME = 4;
/**
 * How many dummies may be shooting at the same time. Four rifles with real
 * rays deleted a stationary pilot in one second; a token makes a squad
 * readable — the others keep aiming, so the pressure comes from turns.
 */
const ENEMY_FIRE_TOKENS = 2;
/**
 * Tracking turn rate, radians/second. Was 5.5 (315°/s — a 180° about-face in
 * 0.57 s), which combined with a cone tested against the body's own yaw to make
 * every grunt omni-sighted: the head was always already swinging onto the
 * pilot, so walking around one was impossible. 3.2 rad/s still tracks a
 * strafing pilot (8 m/s at 7 m is 1.1 rad/s) while leaving a real flank window.
 */
const ENEMY_TURN_RATE = 3.2;
/**
 * Multiplier on the turn rate while the body is orienting on memory instead of
 * on the pilot (lost sight, or searching). 0.12 puts a blind 180° at ~1.7 s and
 * makes "he walked behind me" a state the AI can actually be in.
 */
const ENEMY_BLIND_TURN_SCALE = 0.12;
const ENEMY_RESPAWN_TIME = 5;
const ENEMY_MUZZLE_TIME = 0.07;
// ---- enemy movement -------------------------------------------------------
/*
 * Speed and range band live in `ENEMY_KITS` (combat.ts) per archetype. Every
 * kit stays well under the pilot's ground speed, so disengaging is always an
 * option regardless of what is chasing.
 */
/** How often a strafing dummy picks a new side / distance, seconds. */
const ENEMY_STRAFE_MIN = 1.1;
const ENEMY_STRAFE_MAX = 2.3;
/** Distance of one strafe leg, metres. */
const ENEMY_STRAFE_LEG = 4.5;
/** Repath interval while chasing a moving pilot, seconds. */
const ENEMY_REPATH_TIME = 0.6;
/**
 * Hard cap that keeps a corrective shove legible: no shove may move a body more
 * than 8 cm in one frame, or a squeezed body jumps a metre and reads as a
 * teleport. Walking speed itself needs no cap any more — the engine's fixed-step
 * follower integrates it.
 */
const ENEMY_MAX_STEP = 0.08;
/** Idle dummies shuffle around their post instead of standing like statues. */
const ENEMY_PATROL_RADIUS = 6;
const ENEMY_PATROL_MIN = 3.5;
const ENEMY_PATROL_MAX = 7;
/**
 * How long the squad stands still after AI is switched on. Reaction to a
 * switch is not the same thing as reaction to a pilot: they wake up, look
 * around, and only then start patrolling.
 */
const ENEMY_WAKE_TIME = 1.2;
/**
 * How long "I have been shot" keeps the head turning at the full tracking rate.
 * Long enough for a 180° turn and a beat to look; the body then falls back to
 * the slow blind sweep, so being shot once is not a permanent target lock.
 */
const ENEMY_ALERT_TURN_TIME = 1.0;
/**
 * Turn-rate multiplier for a patrolling body. Walking somewhere is a stroll,
 * not a target lock: at 0.35 a 180° turn takes ~2.8 s, which reads as "turning
 * to look" and gives the pilot time to get out of the way.
 */
const ENEMY_PATROL_TURN_SCALE = 0.35;
/**
 * Incoming rounds are drawn the way outgoing ones are: a short streak flying
 * at the shooter's bullet speed, never a bar spanning muzzle to impact.
 */
const ENEMY_TRACER_STREAK = 2.0;
/**
 * Wider than the pilot's own streak (1.3 cm): incoming fire is 10-40 m away,
 * where 1 cm is well under a pixel, so the round has to carry more screen
 * space to be readable at all. Still a fraction of the range, so it reads as a
 * bullet flying past, not as a bar hanging in the air.
 */
const ENEMY_TRACER_WIDTH = 0.05;
/**
 * A streak nearer than this to the camera is not drawn: at that range the box
 * covers the view instead of reading as a bullet flying past.
 */
const ENEMY_TRACER_NEAR_CULL = 1.6;
// ---- outgoing rounds -------------------------------------------------------
/** Round-robin tracer slots. The CAR can have two rounds in flight at 36 m; four never runs dry. */
const TRACER_POOL_SIZE = 4;
/** Pilot tracer streak width, metres. Thin on purpose: a fat box reads as a slab. */
const TRACER_WIDTH = 0.013;
/** Visual streak length, metres: the part of the trajectory drawn at once. */
const TRACER_STREAK = 1.0;
/** Aim is "on target" inside this many radians. */
const ENEMY_ALIGN_TOLERANCE = 0.22;
/**
 * How much pilot history the dummies remember, in seconds. Must exceed
 * AIM_LAG_MAX so even the slowest tracker always has a sample to read.
 */
const PILOT_TRACK_WINDOW = 0.6;
/** Post-redeploy grace: no damage while the pilot re-materialises. */
const PLAYER_GRACE = 1.4;
const HURT_TIME = 0.32;
const DAMAGE_POP_TIME = 0.5;

/** Perception state machine for a target dummy; see the AI block below. */
export type EnemyState = 'idle' | 'alert' | 'engage' | 'search';

interface Dummy {
  readonly name: string;
  /**
   * Feet position, mutated by the movement step. Authored spawns are frozen
   * data, so this is always a copy — writing through to `ENEMY_SPAWNS` would
   * move the spawn point itself and every respawn with it.
   */
  feet: [number, number, number];
  /** Where the body came from: respawn teleports it back here. */
  readonly homeFeet: readonly [number, number, number];
  /**
   * Threat profile: health multiplier, speed, range band, burst length and turn
   * rate all come from here. The AI below is shared by every body — a heavy is
   * not a different brain, it is a different row of data.
   */
  readonly kit: EnemyKit;
  /** Which row of `ENEMY_KITS` this body came from (for the probe readout). */
  readonly archetype: string;
  /**
   * Uniform body scale, matching the root transform the scene pack authored.
   * Every measurement that has to agree with the visible body (eye height, muzzle
   * offset, hit volumes) multiplies by this.
   */
  readonly bodyScale: number;
  /** Ground speed, m/s. Comes from the weapon the unit carries. */
  readonly moveSpeed: number;
  /**
   * The route last handed to the engine's follower, kept as a mirror so the AI
   * can tell "no route" from "route in progress". Progress itself lives in the
   * entity's `NavigationAgent` row, not here.
   */
  path: NavPoint[];
  /** Where the body is walking to, in world XZ. */
  goal: NavPoint | null;
  repathTimer: number;
  /** Strafing direction (-1 / +1) and its expiry. */
  strafeDir: number;
  strafeTimer: number;
  /** Idle patrol destination, and the clock until it picks the next one. */
  patrol: NavPoint | null;
  patrolTimer: number;
  /** Authored facing, restored on respawn. */
  readonly spawnYaw: number;
  readonly root: EntityHandle;
  readonly muzzle: EntityHandle;
  readonly tracer: EntityHandle;
  /**
   * The gun this dummy carries. Same table the player's arsenal reads:
   * damage, cadence, magazine, reload and bullet speed all come from here.
   */
  readonly weapon: WeaponSpec;
  hp: number;
  alive: boolean;
  yaw: number;
  /** Staleness of this dummy's read on the pilot, seconds (per-dummy skill). */
  readonly aimLag: number;
  fireTimer: number;
  respawnTimer: number;
  muzzleTimer: number;
  /** Ammo left in the current magazine, and the reload clock. */
  ammo: number;
  reloadTimer: number;
  /** Rounds left before the burst pause resets it. */
  burstLeft: number;
  /** Perception state machine: idle → alert → engage → search. */
  state: EnemyState;
  alertTimer: number;
  /** Seconds without a sighting while engaging. */
  lostTimer: number;
  searchTimer: number;
  /** Last world point the dummy saw the pilot at. */
  lastSeen: readonly [number, number, number] | null;
  /** Did this body have clear line of sight on the pilot this frame? */
  sees: boolean;
  /**
   * Seconds left of "I just got shot" urgency. A hit is a bearing the body
   * cannot ignore: while this runs the head turns at full speed toward the
   * remembered impact direction, even without eyes on the pilot. Without it an
   * enemy shot in the back kept strolling — it had no code path from damage to
   * behaviour at all.
   */
  alertTurn: number;
  /**
   * Incoming round in flight. The shot is resolved on the trigger frame (it is
   * hitscan, like the pilot's), so these fields only carry the visual: an
   * origin, a unit direction, the distance to the impact point and a head that
   * travels at the weapon's bullet speed.
   */
  tracerFrom: readonly [number, number, number];
  tracerDir: readonly [number, number, number];
  tracerDist: number;
  tracerTravel: number;
  tracerSpeed: number;
  /** Safety cap so a streak can never outlive its round by accident. */
  tracerTimer: number;
}

export type PilotReadout = Record<string, GameProjectionValue>;

/**
 * The impact spark of one outgoing round, captured on the trigger frame but
 * held back until the tracer's head reaches the hit point, so the spark and
 * the streak land together instead of the spark beating its own bullet in.
 */
interface PendingImpact {
  readonly point: readonly [number, number, number];
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly size: number;
  readonly quat: readonly number[];
}

/** One tracer slot: a streak flying `from` along `dir` at `speed` m/s. */
interface TracerSlot {
  readonly handle: EntityHandle;
  active: boolean;
  from: [number, number, number];
  dir: [number, number, number];
  dist: number;
  travelled: number;
  speed: number;
  pending: PendingImpact | null;
}

export const fpsPilot: Plugin = {
  name: 'pilot-range/gameplay',
  inject: ['world', 'physics', 'gameHost', 'fpsScene'],
  apply(ctx) {
    const world = ctx.world;
    const host = ctx.gameHost;
    if (host === undefined) throw new Error('pilot-range/gameplay requires the App-owned GameHost');
    const scene = ctx.fpsScene as FpsScene | undefined;
    if (scene === undefined) throw new Error('pilot-range/gameplay requires the range scene');

    const camera = resolveSceneEntity(world, scene, 'camera');
    const player = resolveSceneEntity(world, scene, 'player');
    const gun = resolveSceneEntity(world, scene, 'gun');
    /**
     * First-person half of the industry-standard two-model split: the pilot
     * body is a worldmodel. It stays in the scene for its cast shadow and for a
     * future third-person camera, but it must never rasterise into the eye —
     * with the camera at 1.65 m inside a 1.83 m body the alternative is looking
     * at the back faces of its own chest. `Visibility` is the engine-native
     * switch (scene packs reject the component token, so it is attached here at
     * runtime instead of authored in scene.pack.ts).
     */
    const pilotBody = resolveSceneEntity(world, scene, 'pilot-body');
    if (!world.hasComponent(pilotBody, Visibility)) {
      world
        .addComponent(pilotBody, {
          component: Visibility,
          data: { state: VisibilityStateValue.hidden },
        })
        .unwrap();
    }
    /**
     * The viewmodel half. `gun` is the root of every first-person prop (rifle,
     * both slides, both muzzles), and `Visibility` is inherited down ChildOf, so
     * one intent on the root covers the whole rig. Authored as `inherited` here
     * and only flipped when the camera leaves first person — the toggle is a
     * plain ECS write, never a structural change in the frame loop.
     */
    if (!world.hasComponent(gun, Visibility)) {
      world
        .addComponent(gun, {
          component: Visibility,
          data: { state: VisibilityStateValue.inherited },
        })
        .unwrap();
    }
    /**
     * The skinned pilot rig, baked by `forgeax asset import` from pilot.glb:
     * one 49-joint Mixamo skeleton plus Idle / Run / Walk clips. It replaces
     * the static T-pose body with a real animated worldmodel, driven by the
     * engine's own AnimationPlayer — no hand-rolled skinning.
     *
     * Asset identity comes from the package/sourceKey pair, so these are the
     * GUIDs `forgeax asset guid` derives, not arbitrary strings. The load is
     * async and the plugin's apply is sync, so this runs detached and logs its
     * own failure instead of breaking the round startup.
     */
    const pilotRig = {
      scene: '01a24a48-819a-73ff-bef6-081943831f52',
      skin: '01a24a48-819a-73ff-bef6-081fa21d4fa3',
      idle: '01a24a48-819a-73ff-bef6-0820e43aa690',
      run: '01a24a48-819a-73ff-bef6-0821907261b8',
      walk: '01a24a48-819a-73ff-bef6-08234fa8402e',
    } as const;
    let rigRoot: EntityHandle | undefined;
    void (async () => {
      try {
        // Engine 0.5 exposes `load(guid, kind)` per asset; the batch helper in
        // the newer template (`loadMany`) does not exist in this version.
        const sceneHandle = (await host.assets.load(pilotRig.scene, 'scene')).unwrap();
        const skinHandle = (await host.assets.load(pilotRig.skin, 'skin')).unwrap();
        const idle = (await host.assets.load(pilotRig.idle, 'animation-clip')).unwrap();
        const run = (await host.assets.load(pilotRig.run, 'animation-clip')).unwrap();
        const walk = (await host.assets.load(pilotRig.walk, 'animation-clip')).unwrap();
        const skinAsset = host.assets.read(skinHandle).unwrap() as {
          readonly jointPaths: readonly string[];
        };
        const instantiated = worldInstantiateScene(world, sceneHandle, player);
        if (!instantiated.ok) throw instantiated.error;
        rigRoot = instantiated.value.root;

        // The glTF is authored Z-up in centimetres and 18 cm behind the eye
        // line; the synthetic instance root carries identity, so this is the
        // one place the whole rig is placed.
        world
          .set(rigRoot, Transform, {
            pos: PILOT_BODY_LOCAL_POS,
            quat: PILOT_RIG_BASE_QUAT,
            scale: PILOT_RIG_SCALE,
          })
          .unwrap();
        // The row has to exist before the V toggle writes it; a missing
        // component makes `set` fail and poisons the whole World.
        world
          .addComponent(rigRoot, {
            component: Visibility,
            data: { state: VisibilityStateValue.inherited },
          })
          .unwrap();

        // Populate Skin.joints. The asset layer is deliberately name-based (no
        // Entity references), and `worldInstantiateScene` does not build the
        // name map on its own — without this the renderer sees
        // SkeletonAsset.jointCount=49 against Skin.joints.length=0. Each
        // jointPath's last "/" segment is the node name in this subtree.
        const nodeByName = new Map<string, EntityHandle>();
        for (const member of world.iterDescendants(rigRoot)) {
          const label = world.get(member, Name);
          if (label.ok) nodeByName.set(String(label.value.value), member);
        }
        for (const member of world.iterDescendants(rigRoot)) {
          const skin = world.get(member, Skin);
          if (!skin.ok) continue;
          const resolved = resolveSkinJoints(skinAsset.jointPaths, nodeByName, member);
          if (!resolved.ok) throw resolved.error;
          world
            .set(member, Skin, {
              skeleton: skin.value.skeleton,
              joints: Array.from(resolved.value),
            })
            .unwrap();
          console.log(
            '[pilot-rig] skin resolved',
            'entity',
            member,
            'joints',
            resolved.value.length,
            'paths',
            skinAsset.jointPaths.length,
            'mapSize',
            nodeByName.size,
            'samplePath',
            skinAsset.jointPaths[0],
          );
        }
        let meshCount = 0;
        for (const member of world.iterDescendants(rigRoot)) {
          if (world.hasComponent(member, MeshFilter)) meshCount += 1;
        }
        console.log('[pilot-rig] subtree meshes', meshCount, 'root', rigRoot);
        setTimeout(() => {
          const p = world.get(player, Transform).unwrap().pos;
          const c = world.get(camera, Transform).unwrap().pos;
          console.log('[pilot-rig] playerPos', Array.from(p).join(','), 'camPos', Array.from(c).join(','));
        }, 3000);
        // Clip targets are keyed by the glTF node path from the scene root, so
        // every joint needs the same path-derived id the importer used.
        const targets: EntityHandle[] = [];
        for (const member of world.iterDescendants(rigRoot)) {
          const name = world.get(member, Name);
          if (!name.ok) continue;
          const path: string[] = [];
          let cursor: EntityHandle | undefined = member;
          while (cursor !== undefined && cursor !== rigRoot) {
            const label = world.get(cursor, Name);
            if (label.ok) path.unshift(String(label.value.value));
            const parent = world.get(cursor, ChildOf);
            cursor = parent.ok ? parent.value.parent : undefined;
          }
          if (path.length === 0) continue;
          if (!world.hasComponent(member, AnimationTargetId)) {
            world
              .addComponent(member, {
                component: AnimationTargetId,
                data: { value: deriveAnimationTargetId(path) },
              })
              .unwrap();
          }
          targets.push(member);
        }
        world
          .addComponent(player, {
            component: AnimationPlayer,
            data: {
              clips: [idle, run, walk],
              times: [0, 0, 0],
              weights: [1, 0, 0],
              speeds: [1, 1, 1],
              looping: true,
            },
          })
          .unwrap();
        const bound = bindAnimationTargets(world, player, targets);
        if (!bound.ok) throw bound.error;
        // `registerAdvanceAnimationPlayer` installs via `addSystems(Update, ...)`
        // and silently fails to take effect when called this late in the boot,
        // so the tick is driven from the camera system instead — that system
        // already runs before transform propagation, which is exactly the
        // ordering the skinning pass needs.
        console.log('[pilot-rig] rig bound, manual advance enabled');
        // Compare the ids the importer baked into the clip against the ids the
        // instantiated subtree derives. A mismatch binds without error but
        // leaves every joint untouched.
        const clipPayload = host.assets.read(idle) as {
          readonly channels?: readonly { readonly targetId?: string }[];
        };
        console.log(
          '[pilot-rig] clipTargetIds',
          (clipPayload.channels ?? []).slice(0, 3).map((c) => c.targetId).join(' | '),
        );
        console.log(
          '[pilot-rig] sceneTargetIds',
          targets.slice(0, 3).map((t) => world.get(t, AnimationTargetId).unwrap().value).join(' | '),
        );
        // Ground truth for "is it animating": sample one joint's rotation twice
        // a second apart. Frozen bind pose means the advance system never ran.
        const sampleJoint = targets[5] ?? targets[0];
        if (sampleJoint !== undefined) {
          setTimeout(() => {
            const before = Array.from(world.get(sampleJoint!, Transform).unwrap().quat).join(',');
            console.log('[pilot-rig] jointSample', before);
          }, 3000);
        }
        console.log('[pilot-rig] animation system registered');
      } catch (error) {
        console.error('[pilot-rig] skinned rig unavailable', error);
      }
    })();
    const muzzle = resolveSceneEntity(world, scene, 'muzzle');
    const muzzleWingman = resolveSceneEntity(world, scene, 'muzzle-wingman');
    const impact = resolveSceneEntity(world, scene, 'impact');
    const fragNodes = [
      resolveSceneEntity(world, scene, 'frag'),
      resolveSceneEntity(world, scene, 'frag-1'),
    ];
    const boomNode = resolveSceneEntity(world, scene, 'boom');
    const tracerPool: TracerSlot[] = [];
    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      tracerPool.push({
        handle: resolveSceneEntity(world, scene, `tracer-${i}` as SceneKey),
        active: false,
        from: [0, 0, 0],
        dir: [0, 0, -1],
        dist: 0,
        travelled: 0,
        speed: 0,
        pending: null,
      });
    }
    /** Next round-robin slot a fired round claims. */
    let tracerCursor = 0;

    /**
     * Live game-master overrides, owned here and nowhere else: `gm.ts` holds
     * the legal values, the HUD only sends intents, and every damage/health
     * read below goes through this object so a panel change cannot disagree
     * with the authored balance.
     */
    let gm: GmState = GM_DEFAULTS;
    /**
     * The GM panel is a modal over the number row. While it is up, 1 and 2 are
     * "enemies" and "respawn" for the panel, so the weapon slot keys stand down
     * rather than toggling the range and swapping guns in the same keypress.
     */
    let gmPanelOpen = false;
    /**
     * Player-owned settings and perks. The presentation realm sends the whole
     * config on change; the live copy lives here and is sanitised before it is
     * applied. Defaults reproduce the shipped game, so until the player edits
     * anything every multiplier below is exactly 1.
     */
    let playerConfig: PlayerConfig = DEFAULT_CONFIG;
    let bonuses = bonusesOf(playerConfig);
    /** True while either modal (pause / settings / skills) owns the input. */
    let uiPaused = false;

    // Target dummies: authored by the scene, simulated here. Their hit volumes
    // come from the same table the scene draws them from. Each dummy reacts to
    // the pilot with its own delay, so they trail the target by different
    // amounts instead of moving like one machine.
    const allDummies: Dummy[] = ENEMY_SPAWNS.map((spawn, index) => {
      // Kit drives weapon, speed, health and cadence. The marksman is the only
      // body carrying the Wingman: its long hold-the-lane band is what makes the
      // slow heavy hits land, and it is the reason the range is not a wall of
      // identical SMG fire.
      const kit = ENEMY_KITS[spawn.archetype];
      const weapon = WEAPONS[kit === ENEMY_KITS.marksman ? 'wingman' : 'car'];
      return {
        name: spawn.name,
        feet: [spawn.feet[0], spawn.feet[1], spawn.feet[2]],
        homeFeet: spawn.feet,
        kit,
        archetype: spawn.archetype,
        bodyScale: kit.bodyScale,
        moveSpeed: kit.speed,
        path: [],
        goal: null,
        repathTimer: 0,
        strafeDir: index % 2 === 0 ? 1 : -1,
        strafeTimer: Math.random() * ENEMY_STRAFE_MAX,
        patrol: null,
        patrolTimer: ENEMY_PATROL_MIN + Math.random() * (ENEMY_PATROL_MAX - ENEMY_PATROL_MIN),
        spawnYaw: spawn.yaw,
        root: resolveSceneKey(world, scene, `${spawn.key}-root`),
        muzzle: resolveSceneKey(world, scene, `${spawn.key}-muzzle`),
        tracer: resolveSceneKey(world, scene, `${spawn.key}-tracer`),
        weapon,
        hp: Math.round(gm.enemyHp * kit.hpScale),
        alive: true,
        yaw: spawn.yaw,
        aimLag: AIM_LAG_MIN + ((index * 0.37) % 1) * (AIM_LAG_MAX - AIM_LAG_MIN),
        // Staggered first shots: a squad that opens up in lockstep reads as a
        // script, and it deletes a standing pilot before they can react.
        fireTimer: 0.6 + Math.random() * 1.8,
        respawnTimer: 0,
        muzzleTimer: 0,
        tracerFrom: [0, 0, 0],
        tracerDir: [0, 0, 1],
        tracerDist: 0,
        tracerTravel: 0,
        tracerSpeed: weapon.bulletSpeed,
        tracerTimer: 0,
        ammo: weapon.magazine,
        reloadTimer: 0,
        burstLeft: kit.burst,
        state: 'idle',
        alertTimer: 0,
        lostTimer: 0,
        searchTimer: 0,
        lastSeen: null,
        sees: false,
        alertTurn: 0,
      };
    });

    /**
     * The round. Sandbox by default, so the range keeps the behaviour it has
     * always had; a run only puts the first N bodies of the pool on the floor,
     * which is why the live list is a slice and not the pool itself.
     */
    let round: RoundState = sandboxRound();
    /** Bodies currently on the floor. Reassigned whenever the round advances. */
    let dummies: Dummy[] = allDummies.slice(0, SANDBOX_ENEMY_COUNT);

    /**
     * Baked navmesh over the whole arena, built once: the level is static, so
     * the recast bake is a build artifact, not a runtime step. The mesh already
     * has the body radius eroded into it, which is why the movement step never
     * has to worry about clipping a corner.
     */
    const navGrid: NavSurface = buildNavSurface();

    /**
     * Drop both the AI's route mirror and the engine's stored route. Clearing
     * only the mirror would leave the follower walking the old corridor.
     */
    function clearDummyPath(dummy: Dummy): void {
      dummy.path = [];
      setNavigationPath(world, dummy.root, []);
    }

    /** Where the body wants to be, from its state and the range it is holding. */
    function dummyGoal(
      dummy: Dummy,
      sees: boolean,
      distance: number,
      camX: number,
      camZ: number,
    ): NavPoint | null {
      const px = dummy.feet[0];
      const py = dummy.feet[1];
      const pz = dummy.feet[2];
      if (dummy.state === 'engage') {
        if (!sees) {
          // Lost sight this frame but still committed: walk to where the pilot
          // was, which is what makes an enemy look like it is hunting you.
          return dummy.lastSeen === null
            ? null
            : { x: dummy.lastSeen[0], y: dummy.lastSeen[1], z: dummy.lastSeen[2] };
        }
        // The band is the kill profile of the kit: an assault grunt wants to be
        // in your face, a marksman wants the long lane, a heavy plods forward.
        const band = dummy.kit.band;
        // Pull in / back out along the line to the pilot.
        const dx = camX - px;
        const dz = camZ - pz;
        const len = Math.max(1e-4, Math.hypot(dx, dz));
        if (distance > band[1]) {
          return {
            x: px + (dx / len) * ENEMY_STRAFE_LEG,
            y: py,
            z: pz + (dz / len) * ENEMY_STRAFE_LEG,
          };
        }
        if (distance < band[0]) {
          return {
            x: px - (dx / len) * ENEMY_STRAFE_LEG,
            y: py,
            z: pz - (dz / len) * ENEMY_STRAFE_LEG,
          };
        }
        // In the band: sidestep, so the pilot cannot simply track one spot.
        const sx = (-dz / len) * dummy.strafeDir;
        const sz = (dx / len) * dummy.strafeDir;
        return { x: px + sx * ENEMY_STRAFE_LEG, y: py, z: pz + sz * ENEMY_STRAFE_LEG };
      }
      if (dummy.state === 'search' && dummy.lastSeen !== null) {
        return { x: dummy.lastSeen[0], y: dummy.lastSeen[1], z: dummy.lastSeen[2] };
      }
      // Alert is a held breath, not a walk.
      if (dummy.state === 'alert') return null;
      return dummy.patrol;
    }

    /**
     * Walk one dummy along its path. Deliberately kinematic: the grunts have no
     * physics body, and a body pushed by the character controller would fight
     * the pilot for space. Separation is a cheap pairwise nudge instead.
     */
    function stepDummyMovement(
      dummy: Dummy,
      dt: number,
      sees: boolean,
      distance: number,
      camX: number,
      camZ: number,
    ): void {
      dummy.strafeTimer -= dt;
      if (dummy.strafeTimer <= 0) {
        dummy.strafeDir = Math.random() < 0.5 ? -1 : 1;
        dummy.strafeTimer = ENEMY_STRAFE_MIN + Math.random() * (ENEMY_STRAFE_MAX - ENEMY_STRAFE_MIN);
        // A new strafe side means a new goal: drop the stale waypoints.
        clearDummyPath(dummy);
        dummy.goal = null;
        dummy.repathTimer = 0;
      }
      dummy.patrolTimer -= dt;
      // Only pick a new spot when the clock has actually run out. Selecting on
      // `patrol === null` meant a grunt that had never patrolled before — which
      // is every grunt the instant AI is switched on — picked a random bearing
      // on the very first frame and walked off, turning as it went. Flipping AI
      // on behind somebody's back read as "he turned around and stared at me".
      if (dummy.state === 'idle' && dummy.patrolTimer <= 0) {
        const angle = Math.random() * Math.PI * 2;
        const reach = Math.random() * ENEMY_PATROL_RADIUS;
        const spot = nearestWalkable(
          navGrid,
          dummy.homeFeet[0] + Math.cos(angle) * reach,
          dummy.homeFeet[1],
          dummy.homeFeet[2] + Math.sin(angle) * reach,
        );
        dummy.patrol = spot;
        dummy.patrolTimer = ENEMY_PATROL_MIN + Math.random() * (ENEMY_PATROL_MAX - ENEMY_PATROL_MIN);
        clearDummyPath(dummy);
        dummy.repathTimer = 0;
      }

      // Where the body was at the end of last tick, before the fixed-step
      // follower advanced it. Used as the anchor for the wall rewind below.
      const walkFromX = dummy.feet[0];
      const walkFromZ = dummy.feet[2];

      // The follower owns displacement: it consumed the route in FixedUpdate
      // and marked itself arrived (or still following). Read the result back
      // instead of integrating waypoints here.
      const pose = world.get(dummy.root, Transform);
      if (pose.ok) {
        dummy.feet[0] = pose.value.pos[0] ?? dummy.feet[0];
        // Y tracks the route: the range has three walkable tiers, so a grunt
        // walking up a ramp has to actually gain height or every later query
        // would sample the floor underneath the catwalk.
        dummy.feet[1] = pose.value.pos[1] ?? dummy.feet[1];
        dummy.feet[2] = pose.value.pos[2] ?? dummy.feet[2];
      }
      const agent = world.get(dummy.root, NavigationAgent);
      const arrived = !agent.ok || agent.value.status === NavigationAgentStatus.arrived;

      const goal = dummyGoal(dummy, sees, distance, camX, camZ);
      dummy.repathTimer -= dt;
      const goalMoved =
        goal !== null &&
        (dummy.goal === null || Math.hypot(goal.x - dummy.goal.x, goal.z - dummy.goal.z) > 1.2);
      if (goal === null) {
        if (dummy.path.length > 0) {
          clearDummyPath(dummy);
        }
        dummy.goal = null;
        return;
      }
      if (dummy.path.length === 0 || arrived || goalMoved || dummy.repathTimer <= 0) {
        if (dummy.path.length === 0 || arrived || goalMoved) {
          dummy.path = findPath(
            navGrid,
            { x: dummy.feet[0], y: dummy.feet[1], z: dummy.feet[2] },
            goal,
          );
          const route: number[] = [];
          // Each waypoint carries the mesh's own height: on a flat range the
          // feet height was a fine stand-in, but a route that steps onto the
          // catwalk would otherwise be walked at ground level.
          for (const point of dummy.path) route.push(point.x, point.y, point.z);
          // Handing the route to the engine restarts it at waypoint zero and
          // validates every point; a rejected route keeps the previous one.
          setNavigationPath(world, dummy.root, route);
          // Speed can change with kit/state, and a zero-speed agent would sit
          // still while `following` — keep the row in step with the body.
          world.set(dummy.root, NavigationAgent, { speed: dummy.moveSpeed });
        }
        dummy.goal = goal;
        dummy.repathTimer =
          dummy.state === 'engage' ? ENEMY_REPATH_TIME : ENEMY_REPATH_TIME * 2;
      }
      if (dummy.path.length === 0) return;

      // Corrective shoves (squad spacing, breathing room from the pilot) are
      // collected into one vector and clamped, then applied. Doing them raw
      // meant a body squeezed between two neighbours could be displaced a metre
      // in a single frame — that is the teleport, and it is why this is a
      // capped nudge instead of a hard positional fix.
      let pushX = 0;
      let pushZ = 0;
      for (const other of dummies) {
        if (other === dummy || !other.alive) continue;
        const ox = dummy.feet[0] - other.feet[0];
        const oz = dummy.feet[2] - other.feet[2];
        const d = Math.hypot(ox, oz);
        if (d >= 1.1 || d < 1e-4) continue;
        pushX += (ox / d) * (1.1 - d);
        pushZ += (oz / d) * (1.1 - d);
      }
      // A body that walks through the pilot looks broken: keep a metre of room.
      const pdx = dummy.feet[0] - camX;
      const pdz = dummy.feet[2] - camZ;
      const pd = Math.hypot(pdx, pdz);
      if (pd < 1.0 && pd > 1e-4) {
        pushX += (pdx / pd) * (1.0 - pd);
        pushZ += (pdz / pd) * (1.0 - pd);
      }
      const pushLen = Math.hypot(pushX, pushZ);
      if (pushLen > 1e-4) {
        const scale = Math.min(pushLen, ENEMY_MAX_STEP) / pushLen;
        dummy.feet[0] += pushX * scale;
        dummy.feet[2] += pushZ * scale;
      }

      // A shove can put a body a few centimetres inside a wall. Slide back
      // along the frame's own movement instead of snapping to the nearest cell
      // centre: reverting is bounded by one frame of walking, a snap is not.
      if (!isWalkable(navGrid, dummy.feet[0], dummy.feet[1], dummy.feet[2])) {
        let fixed = false;
        for (const back of [0.75, 0.5, 0.25, 0]) {
          const tx = walkFromX + (dummy.feet[0] - walkFromX) * back;
          const tz = walkFromZ + (dummy.feet[2] - walkFromZ) * back;
          if (!isWalkable(navGrid, tx, dummy.feet[1], tz)) continue;
          dummy.feet[0] = tx;
          dummy.feet[2] = tz;
          fixed = true;
          break;
        }
        if (!fixed) {
          const safe = nearestWalkable(navGrid, dummy.feet[0], dummy.feet[1], dummy.feet[2], 2);
          if (safe !== null) {
            dummy.feet[0] = safe.x;
            dummy.feet[2] = safe.z;
          }
        }
      }
    }

    /**
     * "I have been hit."
     *
     * Damage used to be the one input the AI could not see: the round landed,
     * hp dropped, and the body kept patrolling. Being hit is a *bearing* — the
     * body knows which way the round came from, better than it knows a noise —
     * so it turns quickly (`desiredFacing` urgent path), remembers a point
     * roughly there and goes hunting. A body already engaging only refreshes
     * that bearing: it is not distracted by fire from where it is already
     * looking.
     */
    function alertDummy(dummy: Dummy, fromX: number, fromZ: number): void {
      if (!dummy.alive) return;
      const dx = fromX - dummy.feet[0];
      const dz = fromZ - dummy.feet[2];
      const dist = Math.max(0.5, Math.hypot(dx, dz));
      // ±14°, tighter than hearing: a bullet tells you more than a bang. Still
      // a bearing, not a coordinate — the body has to go and look.
      const spin = (Math.random() * 2 - 1) * 0.25;
      const cos = Math.cos(spin);
      const sin = Math.sin(spin);
      const nx = (dx * cos - dz * sin) / dist;
      const nz = (dx * sin + dz * cos) / dist;
      dummy.lastSeen = [
        dummy.feet[0] + nx * dist,
        dummy.feet[1] + 1.2,
        dummy.feet[2] + nz * dist,
      ];
      dummy.alertTurn = ENEMY_ALERT_TURN_TIME;
      dummy.patrol = null;
      dummy.patrolTimer = ENEMY_PATROL_MIN;
      if (dummy.state === 'idle' || dummy.state === 'alert') {
        dummy.state = 'alert';
        // Shorter than a sighting's reaction beat: it does not need time to
        // decide that being shot at is bad.
        dummy.alertTimer = ENEMY_ALERT_TIME * 0.5;
      } else if (dummy.state === 'search') {
        dummy.searchTimer = ENEMY_SEARCH_TIME;
      }
    }

    /**
     * Squad comms: whoever has eyes on the pilot tells the rest of the team.
     *
     * Peers get a *reported* position, not a sensor feed — the bearing is
     * scattered by ±9° and pushed 10% out, so they turn toward the right slice
     * of the range and walk over to look. Without this the range was four
     * independent sentries: you could flank one and the other three never
     * noticed their squadmate dying ten metres away.
     */
    function shareContact(source: Dummy): void {
      if (source.lastSeen === null) return;
      for (const peer of dummies) {
        if (peer === source || !peer.alive) continue;
        // Already fighting? It has better information than a shouted grid ref.
        if (peer.state === 'engage') continue;
        const dist = Math.hypot(peer.feet[0] - source.feet[0], peer.feet[2] - source.feet[2]);
        if (dist > ENEMY_SHARE_RADIUS) continue;

        const dx = source.lastSeen[0] - peer.feet[0];
        const dz = source.lastSeen[2] - peer.feet[2];
        const len = Math.max(0.5, Math.hypot(dx, dz));
        const spin = (Math.random() * 2 - 1) * 0.16;
        const cos = Math.cos(spin);
        const sin = Math.sin(spin);
        const reach = len * 1.1;
        peer.lastSeen = [
          peer.feet[0] + ((dx * cos - dz * sin) / len) * reach,
          peer.feet[1] + 1.2,
          peer.feet[2] + ((dx * sin + dz * cos) / len) * reach,
        ];
        peer.patrol = null;
        peer.patrolTimer = ENEMY_PATROL_MIN;
        if (peer.state === 'idle') {
          peer.state = 'alert';
          // Slightly longer than a sighting: a radio call takes a beat to act
          // on, and it keeps the whole squad from pivoting in the same frame.
          peer.alertTimer = ENEMY_ALERT_TIME * (1.2 + Math.random() * 0.6);
        } else if (peer.state === 'search') {
          peer.searchTimer = ENEMY_SEARCH_TIME;
        }
      }
    }

    /**
     * A noise woke the squad. Sound is a lead, not a sighting: nobody fires at
     * a sound, but everybody turns toward it and goes to look. That is the
     * whole point of hearing — it makes flanking a decision rather than a free
     * kill, without handing the AI wallhacks.
     */
    function hearNoise(x: number, z: number, radius: number): void {
      // Nothing is listening when the AI is off: skipping here keeps the quiet
      // state truly quiet and saves the loop while the pilot practices movement.
      if (!gm.enemies || !gm.enemyAi) return;
      for (const dummy of dummies) {
        if (!dummy.alive) continue;
        if (Math.hypot(dummy.feet[0] - x, dummy.feet[2] - z) > radius) continue;
        // Already fighting? Its eyes are the better sensor; do not interrupt.
        if (dummy.state === 'engage') continue;
        // Sound is a bearing, not a tracker. The remembered point is scattered
        // by up to ~22° and pushed 30% further out, so a grunt that hears a
        // shot walks to "over there" instead of straight to the pilot's boots;
        // finding him still takes eyes.
        const dx = x - dummy.feet[0];
        const dz = z - dummy.feet[2];
        const dist = Math.max(0.5, Math.hypot(dx, dz));
        const spin = (Math.random() * 2 - 1) * 0.38;
        const cos = Math.cos(spin);
        const sin = Math.sin(spin);
        const nx = (dx * cos - dz * sin) / dist;
        const nz = (dx * sin + dz * cos) / dist;
        const reach = dist * 1.3;
        dummy.lastSeen = [
          dummy.feet[0] + nx * reach,
          dummy.feet[1] + 1.2,
          dummy.feet[2] + nz * reach,
        ];
        dummy.patrol = null;
        dummy.patrolTimer = 0;
        if (dummy.state === 'idle') {
          dummy.state = 'alert';
          dummy.alertTimer = ENEMY_ALERT_TIME * 0.6;
        } else if (dummy.state === 'search') {
          dummy.searchTimer = ENEMY_SEARCH_TIME;
        }
      }
    }

    /**
     * The pilot's recent positions. A dummy does not aim at the pilot: it aims
     * at where the pilot was `aimLag` seconds ago, which is the whole reason a
     * moving target is hard to hit.
     */
    const pilotTrack: PilotTrackPoint[] = [];
    let simTime = 0;
    /** Latest tracking multiplier, for the HUD and the pilot readout. */
    let evadeReadout = 1;

    let yaw = 0;
    let pitch = 0;
    // Pointer-lock deltas are filtered before they reach the camera: see
    // look.ts for why a raw delta cannot be trusted on every frame.
    const look = createLookGuard();
    /** Seconds left of the post-redeploy pitch levelling (yaw is never yanked). */
    let pitchRecenter = 0;
    let move: MoveState = IDLE_STATE;
    // The live capsule half-height; the physics backend re-reads primitive
    // collider dimensions every tick and rebuilds the native shape on change,
    // so writing the ECS component is the whole update.
    let capsuleHalf = STAND_HALF_HEIGHT;
    // Shrink choreography: the backend applies the new halfHeight around the
    // tick (syncBackend pass), not synchronously with the write. Spend two
    // moveAndSlide calls pushing the body down by the height delta — the first
    // resolves against the still-tall capsule (a no-op against the floor), the
    // second lands the freshly shrunk capsule on the ground, so the slide never
    // starts airborne (a grounded flicker would cancel it immediately).
    let capsuleDropFrames = 0;
    let capsuleDropDelta = 0;
    // KCC anti-jam counter: consecutive ticks with slide-worthy speed but no
    // horizontal progress (corner wedge).
    let jamTicks = 0;
    let intent: MoveIntent = { wishX: 0, wishZ: 0, sprint: false, jump: false, crouchPressed: false, crouchHeld: false };
    let jumpQueued = false;
    let crouchQueued = false;
    let eyeOffset = EYE_OFFSET_STAND;
    /**
     * Third-person camera. The pilot body is the worldmodel half of the split:
     * hidden in first person (the camera would sit inside its own chest),
     * visible here because there is finally a lens far enough away to frame it.
     */
    let thirdPerson = false;
    /** Which locomotion clip the rig currently weights: 0 idle, 1 run, 2 walk. */
    let animChoice = 0;
    /** Playback rate last written, so trivial speed drift does not spam writes. */
    let animRate = 1;
    /** Body yaw, smoothed toward the movement direction while moving. */
    let modelYaw = 0;
    let roll = 0;
    // Two-slot arsenal: per-weapon magazines survive a swap (see weapons.ts).
    let arsenal: Arsenal = createArsenal('car');
    let reloadTimer = 0;
    let fireTimer = 0;
    /** Swap lockout; the next gun is not ready until this expires. */
    let drawTimer = 0;
    let muzzleTimer = 0;
    let impactTimer = 0;
    /** Fixed climb + bloom of the current burst; see gameplay/recoil.ts. */
    let recoil: RecoilState = RECOIL_REST;
    /**
     * The climb *as the camera sees it*: `recoil` is the logical kick, this
     * follows it through a short exponential so a shot's whole rise is not
     * delivered in one frame. Only the camera and the shot ray read it, which
     * is what keeps the reticle and the bullet pointing the same way.
     */
    let recoilView: RecoilState = RECOIL_REST;
    let recoilKick = 0;
    let bobPhase = 0;
    /** Smoothed lens value; the camera gets this, never the raw target. */
    let fov = BASE_FOV;
    let sprintBlend = 0;
    /** Sprint is a toggle, not a hold: tap Shift to run, tap again to walk. */
    let sprintOn = false;
    let grounded = true;
    /** Countdown to the next audible footfall (see HEAR_RUN_RADIUS). */
    let footstepTimer = 0;
    // The controller's own grounded flag for the *previous* fixed step. The
    // post-move `grounded` above flips a step late (it is read after
    // moveAndSlide), so comparing against it never sees the touchdown frame.
    let controllerWasGrounded = true;
    let hudTimer = 0;
    let hitTick = 0;
    let prevJumps = 0;
    let prevGrounded = true;
    // ---- pilot vitals + combat feedback ----------------------------------
    let hp = PLAYER_MAX_HP;
    let hurtTimer = 0;
    let graceTimer = PLAYER_GRACE;
    let kills = 0;
    // ---- pilot abilities (TTF2 loadout: tactical / ordnance / core) -------
    // Stim (Q): a short burst of pilot speed. Ordnance (G): two frags that can
    // both be live at once — throw one, and the next is ready immediately.
    // Thrown ballistically, detonating on their own fuses. Core (X): earned by
    // eliminations, doubles weapon damage while it runs.
    const STIM_TIME = 4;
    const STIM_COOLDOWN = 14;
    const STIM_SPEED_MULT = 1.35;
    const FRAG_CARRIED = 2;
    const FRAG_FUSE = 1.9;
    /** Seconds per restored grenade, one at a time, capped at FRAG_CARRIED. */
    const FRAG_REGEN_TIME = 8;
    const FRAG_RADIUS = 5;
    const FRAG_BASE_DAMAGE = 150;
    /**
     * Self-damage at the centre of your own blast. No GM/bonus/ult scaling: a
     * grenade does not hit harder because your rifle does. 120 at the epicentre
     * kills a full-health pilot, and the same 65% falloff as enemy damage means
     * the rim of the blast is survivable.
     */
    const FRAG_SELF_DAMAGE = 120;
    /** Damage lost from the centre of the blast to its rim (0..1). */
    const FRAG_FALLOFF = 0.65;
    /**
     * Hold-to-throw: G arms the frag, releasing throws it at a fixed speed —
     * the hold is for aiming, never for power or cooking. 22 m/s with the 0.35
     * upward bias is a long, readable lob (~20 m at level pitch) rather than
     * the old 13 m/s toss that dropped 7 m out.
     */
    const FRAG_THROW_SPEED = 22;
    const ULT_KILLS_NEEDED = 4;
    const ULT_TIME = 12;
    let stimTimer = 0;
    let stimCd = 0;
    let ultCharge = 0;
    let ultTimer = 0;
    let frags = FRAG_CARRIED;
    /** Seconds banked toward the next grenade while below the cap. */
    let fragRegen = 0;
    let boomTimer = 0;
    /** Hold-to-throw arm state: G down arms, G up releases the throw. */
    let fragArmed = false;
    /**
     * Live grenades: one slot per carried frag, each with its own body, fuse
     * and ballistic state. Two can be in the air at once, so the second throw
     * is never gated on the first one landing.
     */
    interface LiveFrag {
      readonly node: EntityHandle;
      active: boolean;
      fuse: number;
      pos: number[];
      vel: number[];
    }
    const fragPool: LiveFrag[] = fragNodes.map((node) => ({
      node,
      active: false,
      fuse: 0,
      pos: [0, 0, 0],
      vel: [0, 0, 0],
    }));
    let lastHitZone: HitZone = 'body';
    let lastDamage = 0;
    let damageTimer = 0;
    let hitHead = false;
    /** Monotonic id for damage-number events; the HUD uses it as a DOM key. */
    let popSeq = 0;
    /** Screen-space bearing of the last hit: 0 ahead, +90 right, ±180 behind. */
    let lastHurtDir = 0;
    const post = (message: Record<string, unknown>) => {
      try {
        host.port?.postMessage(message);
      } catch {
        // The presentation port can disappear during teardown.
      }
    };

    // ---- weapon slots ----------------------------------------------------
    // Both view models hang off the same `gun` anchor; a swap stows one by
    // writing zero scale and brings the other back to its authored scale. Doing
    // it with scale (instead of moving the node out of frame) keeps the two
    // guns on one animation rig, so bob and recoil need no per-weapon branches.
    const gunCar = resolveSceneEntity(world, scene, 'gun-car-smg');
    const gunWingman = resolveSceneEntity(world, scene, 'gun-wingman');
    const viewNodes: Readonly<Record<WeaponId, EntityHandle>> = { car: gunCar, wingman: gunWingman };
    const STOWED: readonly [number, number, number] = [0, 0, 0];
    const showWeapon = (active: WeaponId): void => {
      for (const id of WEAPON_ORDER) {
        const scale = id === active ? WEAPONS[id].viewScale : STOWED;
        world.set(viewNodes[id], Transform, { scale: [scale[0], scale[1], scale[2]] }).unwrap();
      }
    };
    // Start on the CAR: the Wingman's authored scale has to be stowed or both
    // guns hang in front of the camera on the first frame.
    showWeapon('car');

    ctx.effect(function* () {
      host.setPointerLockAllowed?.(true);
      yield () => host.setPointerLockAllowed?.(false);

      // ------------------------------------------------------------ navigation
      // Route following belongs to the engine: `navigationFollowSystem` walks a
      // `NavigationAgent` along its stored points in the fixed step, before the
      // scene propagates transforms. The AI still decides *what* route to take
      // (and shoves bodies apart afterwards); it never integrates waypoints by
      // hand. `navigationPlugin` is not installed because its only extra job is
      // mounting Scene, which this App already owns.
      //
      // Registered inside the effect on purpose: a system registration is a side
      // effect, and a reload that does not remove it collides with the fixed
      // system name `navigation/follow-path`.
      world.addSystem(FixedUpdate, navigationFollowSystem).unwrap();
      yield () => world.removeSystem(FixedUpdate, NAVIGATION_FOLLOW_SYSTEM).unwrap();

      // Every body gets an agent row up front: the follower ignores entities
      // without one, and adding a component is a structural change, not
      // something to do inside the movement hot path.
      for (const dummy of dummies) {
        if (world.hasComponent(dummy.root, NavigationAgent)) continue;
        world
          .addComponent(dummy.root, {
            component: NavigationAgent,
            data: {
              path: new Float32Array(0),
              waypoint: 0,
              speed: dummy.moveSpeed,
              status: NavigationAgentStatus.idle,
            },
          })
          .unwrap();
      }

      // ---------------------------------------------------------------- input
      world
        .addSystem(Update, {
          name: 'pilot-range-input',
          after: [FRAME_START_SCAN_SYSTEM_NAME],
          before: [FixedUpdate],
          queries: [],
          fn: () => {
            const input = world.getResource<InputSnapshot>(INPUT_SNAPSHOT_RESOURCE_KEY);
            const locked = input.mouse.pointerLocked;
            const dt = world.getResource(Time).delta;
            const rawDelta = input.mouse.movementDelta;
            const turn = guardLook(look, { dx: rawDelta.x, dy: rawDelta.y }, locked, dt);
            // Look sensitivity is player-configurable: the default config stores
            // exactly LOOK_SENSITIVITY, so an untouched setup turns identically.
            // While a menu owns the input the turn is dropped entirely.
            const sensitivity = playerConfig.settings.sensitivity;
            if (turn.dx !== 0 && !uiPaused) yaw -= turn.dx * sensitivity;
            if (turn.dy !== 0 && !uiPaused) {
              pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - turn.dy * sensitivity));
            }
            // Redeploy levels the view gently instead of snapping the camera
            // to a heading the player was not looking at: a sudden yaw jump
            // reads as the game turning your head for you. The moment the
            // player looks up or down themselves, hand the pitch back.
            if (turn.dy !== 0) pitchRecenter = 0;
            if (pitchRecenter > 0) {
              pitchRecenter = Math.max(0, pitchRecenter - dt);
              pitch += (0 - pitch) * Math.min(1, 14 * dt);
              if (pitchRecenter === 0) pitch = 0;
            }
            const forward = Number(input.keyboard.downCode('KeyW') || input.keyboard.downCode('ArrowUp')) -
              Number(input.keyboard.downCode('KeyS') || input.keyboard.downCode('ArrowDown'));
            const strafe = Number(input.keyboard.downCode('KeyD') || input.keyboard.downCode('ArrowRight')) -
              Number(input.keyboard.downCode('KeyA') || input.keyboard.downCode('ArrowLeft'));
            const sinYaw = Math.sin(yaw);
            const cosYaw = Math.cos(yaw);
            // Forward is -Z at yaw 0 (camera looks down -Z).
            const wishX = strafe * cosYaw - forward * sinYaw;
            const wishZ = -strafe * sinYaw - forward * cosYaw;
            const length = Math.hypot(wishX, wishZ);
            const shiftPressed =
              input.keyboard.justPressedCode('ShiftLeft') || input.keyboard.justPressedCode('ShiftRight');
            if (shiftPressed) sprintOn = !sprintOn;
            intent = {
              // A paused menu suppresses movement: the world keeps rendering but
              // the pilot stands still, which is what "pause" means here.
              wishX: uiPaused || length <= 1e-4 ? 0 : wishX / length,
              wishZ: uiPaused || length <= 1e-4 ? 0 : wishZ / length,
              sprint: sprintOn,
              jump: false,
              crouchPressed: false,
              crouchHeld: !uiPaused && (input.keyboard.downCode('ControlLeft') || input.keyboard.downCode('KeyC')),
            };
            if (!uiPaused) {
              jumpQueued ||= input.keyboard.justPressedCode('Space');
              crouchQueued ||= input.keyboard.justPressedCode('ControlLeft') || input.keyboard.justPressedCode('KeyC');
            }

            // Weapon: hitscan with a per-weapon magazine, fire rate and reload.
            // Slots are picked outright with 1 and 2, the way every shooter does
            // it, and the wheel cycles through the same order (down = next).
            // Q is deliberately NOT bound: it is the ability key in this genre
            // and has to stay free for skills. The number row is skipped while
            // the GM panel is open - there 1/2 drive the panel - and the wheel
            // is skipped while a modal owns the input, where it scrolls the
            // panel instead of swapping guns.
            const wasActive = arsenal.active;
            let wanted: WeaponId | null = null;
            // F2 切换「一局」与「靶场」：sandbox 是无限复原的老靶场，run 才是
            // 有波次和胜负的一局。放在武器键之前，避免和数字键抢。
            if (!gmPanelOpen && input.keyboard.justPressedCode('F2')) {
              if (round.mode === 'sandbox') {
                // A fresh run starts from a clean pilot: kills, gun and vitals
                // from the last run would otherwise leak into wave 1.
                resetSession();
                // A run is a firefight: spawning a wave that never shoots back
                // is not "easy", it is broken. The GM AI switch still turns the
                // dummies off (that is what it is for), but a round never opens
                // on a silent range.
                if (!gm.enemyAi) applyGm({ enemyAi: true });
                applyRound(startRound());
              } else {
                applyRound(sandboxRound());
              }
            }
            // F3 / F4 are the round-rule debugging keys: clear the wave, or
            // take the fatal hit. Clearing three waves is a rule, not a reflex,
            // and a headless probe cannot reliably aim at four moving bodies
            // for forty seconds — so the rules get a direct entry point.
            if (!gmPanelOpen && input.keyboard.justPressedCode('F3')) {
              for (const body of dummies) if (body.alive) killDummy(body);
            }
            if (!gmPanelOpen && input.keyboard.justPressedCode('F4')) damagePlayer(1000);
            if (!gmPanelOpen && input.keyboard.justPressedCode('Digit1')) wanted = 'car';
            else if (!gmPanelOpen && input.keyboard.justPressedCode('Digit2')) wanted = 'wingman';
            if (wanted === null && !gmPanelOpen && !uiPaused && input.mouse.wheelDelta !== 0) {
              wanted = cycleWeapon(wasActive, input.mouse.wheelDelta);
            }
            if (wanted !== null && wanted !== wasActive) {
              arsenal = switchWeapon(arsenal, wanted);
            }
            // Drop the other gun's view model the moment the slot changes. The
            // swap also cancels a reload and a fresh burst: swapping is not a
            // free reload, and the next gun starts on the clean opening kick.
            if (arsenal.active !== wasActive) {
              reloadTimer = 0;
              fireTimer = 0;
              muzzleTimer = 0;
              drawTimer = WEAPONS[arsenal.active].drawTime;
              recoil = RECOIL_REST;
              recoilView = RECOIL_REST;
              recoilKick = 0;
              showWeapon(arsenal.active);
              post({ channel: HUD_CHANNEL, sfx: 'swap' });
            }
            // Read the spec *after* the swap: the frame you switch on must
            // already use the new gun's magazine and cadence.
            const spec = activeSpec(arsenal);
            drawTimer = Math.max(0, drawTimer - world.getResource(Time).delta);
            if (reloadTimer > 0) {
              reloadTimer = Math.max(0, reloadTimer - world.getResource(Time).delta);
              if (reloadTimer === 0) {
                arsenal = refill(arsenal);
                post({ channel: HUD_CHANNEL, sfx: 'reloaddone' });
              }
            }
            fireTimer = Math.max(0, fireTimer - world.getResource(Time).delta);
            const holding = input.mouse.button(0);
            // The Wingman is a revolver: one round per click, so a held trigger
            // must not turn it into a 156 rpm auto. `justPressed` is the frame
            // the button goes down, which is exactly one round.
            const wantsFire = !uiPaused && (spec.automatic ? holding : input.mouse.justPressed(0));
            // Quickdraw shortens reload and draw time. Rank 0 => rate 1 => the
            // exact authored reload time, so the shipped cadence is untouched.
            if (!uiPaused && input.keyboard.justPressedCode('KeyR') && reloadTimer === 0 && activeAmmo(arsenal) < spec.magazine) {
              reloadTimer = spec.reloadTime / bonuses.reloadRate;
              post({ channel: HUD_CHANNEL, sfx: 'reload' });
            }
            if (locked && wantsFire && drawTimer === 0 && fireTimer === 0 && reloadTimer === 0 && activeAmmo(arsenal) > 0) {
              fire();
            }
            if (locked && !uiPaused && holding && fireTimer === 0 && reloadTimer === 0 && activeAmmo(arsenal) === 0) {
              reloadTimer = spec.reloadTime / bonuses.reloadRate;
              post({ channel: HUD_CHANNEL, sfx: 'reload' });
            }

            // ---- camera rig: V toggles first / third person ----------------
            // Both halves of the two-model split are one ECS write each. In
            // third person the pilot body comes back for the lens to frame and
            // the viewmodel rig goes away, because a rifle parented to the
            // camera would otherwise hang in mid-air behind the pilot's head.
            if (locked && !uiPaused && input.keyboard.justPressedCode('KeyV')) {
              thirdPerson = !thirdPerson;
              console.log('[camera-rig] thirdPerson', thirdPerson, 'rigRoot', rigRoot ?? 'none');
              // The skinned rig replaces the static body once it loads; until
              // then the authored mesh is all there is to show.
              const body = rigRoot ?? pilotBody;
              world
                .set(body, Visibility, {
                  state: thirdPerson ? VisibilityStateValue.visible : VisibilityStateValue.hidden,
                })
                .unwrap();
              world
                .set(gun, Visibility, {
                  state: thirdPerson ? VisibilityStateValue.hidden : VisibilityStateValue.inherited,
                })
                .unwrap();
              const readBody = world.get(body, Visibility);
              const readGun = world.get(gun, Visibility);
              console.log(
                '[camera-rig] vis body',
                readBody.ok ? readBody.value.state : 'missing',
                'gun',
                readGun.ok ? readGun.value.state : 'missing',
                'camPos',
                world.get(camera, Transform).unwrap().pos.join(','),
              );
              const probeCam = () => {
                const p = world.get(camera, Transform).unwrap().pos;
                console.log('[camera-rig] +1s camPos', p.join(','));
              };
              setTimeout(probeCam, 1000);
            }

            // ---- abilities: Q stim / G frag / X core --------------------------
            if (locked && !uiPaused && input.keyboard.justPressedCode('KeyQ') && stimCd === 0) {
              stimTimer = STIM_TIME;
              stimCd = STIM_COOLDOWN;
              post({ channel: HUD_CHANNEL, sfx: 'stim' });
            }
            if (
              locked &&
              !uiPaused &&
              input.keyboard.justPressedCode('KeyG') &&
              frags > 0 &&
              !fragArmed
            ) {
              // Arm only: the grenade is drawn. It is consumed (and launched)
              // when the key is released; the hold aims, it never charges.
              // A frag already in the air does NOT block arming: the next one
              // is thrown as soon as the trigger comes back up.
              fragArmed = true;
              post({ channel: HUD_CHANNEL, sfx: 'frag' });
            }
            if (input.keyboard.upCode('KeyG') && fragArmed) {
              fragArmed = false;
              frags -= 1;
              const camT = world.get(camera, Transform).unwrap();
              // Throw along the barrel axis, with a bit of upward arc: the
              // grenade should visibly fly and bounce, not teleport. Fixed
              // power — holding G only aims, it never charges the throw.
              const power = FRAG_THROW_SPEED;
              const cosPitch = Math.cos(pitch);
              const dir = [-Math.sin(yaw) * cosPitch, Math.sin(pitch) + 0.35, -Math.cos(yaw) * cosPitch] as const;
              // Claim the first free body. There is one slot per carried frag,
              // so a free slot always exists here (frags > 0 gated the arm).
              const live = fragPool.find((slot) => !slot.active) ?? fragPool[0]!;
              live.active = true;
              live.fuse = FRAG_FUSE;
              live.pos = [
                (camT.pos[0] ?? 0) + dir[0] * 0.5,
                (camT.pos[1] ?? 0) + dir[1] * 0.5 - 0.15,
                (camT.pos[2] ?? 0) + dir[2] * 0.5,
              ];
              live.vel = [dir[0] * power, dir[1] * power, dir[2] * power];
            }
            if (locked && !uiPaused && input.keyboard.justPressedCode('KeyX') && ultCharge >= 1 && ultTimer === 0) {
              ultCharge = 0;
              ultTimer = ULT_TIME;
              post({ channel: HUD_CHANNEL, sfx: 'stim' });
            }
            // Ordnance replenishes on a clock: every FRAG_REGEN_TIME seconds a
            // thrown frag comes back, up to the carried cap. The timer only
            // banks while one is actually missing, so a full belt never eats
            // the charge and the first grenade is not free.
            if (frags < FRAG_CARRIED) {
              fragRegen += dt;
              if (fragRegen >= FRAG_REGEN_TIME) {
                frags += 1;
                fragRegen = frags >= FRAG_CARRIED ? 0 : fragRegen - FRAG_REGEN_TIME;
                post({ channel: HUD_CHANNEL, sfx: 'frag' });
              }
            } else {
              fragRegen = 0;
            }
          },
        })
        .unwrap();
      yield () => world.removeSystem(Update, 'pilot-range-input').unwrap();

      // ------------------------------------------------------------- movement
      world
        .addSystem(FixedUpdate, {
          name: 'pilot-range-movement',
          queries: [],
          fn: () => {
            if (!world.hasResource('PhysicsWorld')) return;
            const physics = world.getResource<PhysicsWorld>('PhysicsWorld');
            if (!physics.hasBody(player)) return;
            const dt = world.getResource(FixedTime).delta;
            const transform = world.get(player, Transform).unwrap();
            const controller = world.get(player, CharacterController).unwrap();
            const position = [
              transform.pos[0] ?? 0,
              transform.pos[1] ?? 0,
              transform.pos[2] ?? 0,
            ] as const;
            const wall = controller.grounded ? null : probeWall(position);
            const stepIntent: MoveIntent = {
              ...intent,
              jump: jumpQueued,
              crouchPressed: crouchQueued,
              // Fleetfoot raises the ground target speed by up to 24%; an
              // active stim stacks its own short burst on top of it.
              speedScale: bonuses.moveSpeed * (stimTimer > 0 ? STIM_SPEED_MULT : 1),
            };
            // Forced crouch: while a slide is active, check whether standing
            // height fits under the ceiling above the feet. The whitebox
            // raycast is authoritative — the scene colliders are built from it.
            // Any hit inside standing height is a ceiling (slide gate, platform
            // underside, ramp overhang) and blocks the stand-up.
            let canStand = true;
            if (move.sliding) {
              const feetY = position[1] - capsuleHalf - PLAYER_RADIUS;
              const ceiling = raycastLevel(
                [position[0], feetY + 0.05, position[2]],
                [0, 1, 0],
                STAND_HALF_HEIGHT * 2 + PLAYER_RADIUS * 2 - 0.05,
              );
              canStand = ceiling === null;
            }
            // Touchdown is a transition of the controller's own flag, so it is
            // sampled here (before the move) and remembered for the next step.
            const controllerGrounded = controller.grounded === true;
            const wasGrounded = controllerWasGrounded;
            controllerWasGrounded = controllerGrounded;
            // Horizontal look vector (forward is -Z at yaw 0). The movement
            // step needs it to refuse "backwards" wall runs: travel along a
            // surface while facing the other way is a backpedal, not a run.
            const facingX = -Math.sin(yaw);
            const facingZ = -Math.cos(yaw);
            move = stepMovement(
              move,
              stepIntent,
              { grounded: controllerGrounded, wasGrounded, wall, canStand, facing: { x: facingX, z: facingZ } },
              dt,
            );
            jumpQueued = false;
            crouchQueued = false;

            // Capsule height follows the slide state, but the physics backend
            // applies the new halfHeight one tick late, at whatever position
            // the body has by then. Growing while airborne (slide hop) would
            // therefore embed the taller capsule into the floor and wedge the
            // KCC — so the capsule only grows back while grounded and not
            // rising. Shrinking keeps the capsule center fixed, which lifts the
            // feet off the floor by the height delta — the drop choreography
            // settles that; growing lowers the feet by the same delta — one
            // teleport raises the body, and the brief float is caught by ground
            // snap / gravity.
            const standReady = controller.grounded && move.vy <= 0.01;
            const targetHalf = move.sliding
              ? SLIDE_HALF_HEIGHT
              : standReady
                ? STAND_HALF_HEIGHT
                : capsuleHalf;
            if (targetHalf !== capsuleHalf) {
              world.set(player, Collider, { halfHeight: targetHalf }).unwrap();
              if (targetHalf < capsuleHalf) {
                capsuleDropFrames = 2;
                capsuleDropDelta = capsuleHalf - targetHalf + 0.05;
              } else {
                physics.teleport(
                  player,
                  vec3.create(position[0], position[1] + (targetHalf - capsuleHalf), position[2]),
                );
              }
              capsuleHalf = targetHalf;
            }
            const drop = capsuleDropFrames > 0 ? capsuleDropDelta : 0;
            if (capsuleDropFrames > 0) capsuleDropFrames -= 1;
            const preVy = move.vy;
            const wasAirborne = !grounded;
            physics.moveAndSlide(
              player,
              vec3.create(move.vx * dt, move.vy * dt - drop, move.vz * dt),
            );
            grounded = world.get(player, CharacterController).unwrap().grounded === true;
            // A hard landing is audible: the grunts do not need to see the drop
            // to know something came down over there.
            if (wasAirborne && grounded && preVy < -6) {
              const landed = world.get(player, Transform).unwrap().pos;
              hearNoise(landed[0] ?? 0, landed[2] ?? 0, HEAR_LAND_RADIUS);
            }

            // ---- footstep noise -------------------------------------------
            // Movement is the pilot's only continuous tell. Running, wall
            // running and sliding all carry; crouch-walking (low ground speed)
            // and standing still are silent. Before this, hearing only ever
            // fired on gunshots, so sprinting up behind a grunt was free.
            const groundSpeed = Math.hypot(move.vx, move.vz);
            const stepKind = move.wallRun
              ? 'wall'
              : move.sliding
                ? 'slide'
                : grounded && groundSpeed > 4.5
                  ? 'run'
                  : null;
            if (stepKind === null) {
              footstepTimer = 0;
            } else {
              footstepTimer -= dt;
              if (footstepTimer <= 0) {
                // Faster steps when sprinting, slower scrapes on a wall.
                footstepTimer =
                  stepKind === 'wall' ? 0.26 : stepKind === 'slide' ? 0.3 : 0.34;
                const feetPos = world.get(player, Transform).unwrap().pos;
                hearNoise(
                  feetPos[0] ?? 0,
                  feetPos[2] ?? 0,
                  stepKind === 'wall'
                    ? HEAR_WALLRUN_RADIUS
                    : stepKind === 'slide'
                      ? HEAR_SLIDE_RADIUS
                      : HEAR_RUN_RADIUS,
                );
              }
            }

            // Anti-jam: a KCC corner wedge (wall end, box corner) can cancel
            // every horizontal move while the pilot still carries tangent
            // speed — the capsule ends up depenetrated into the block and
            // frozen. When the velocity has a real along-wall component but
            // the capsule did not move at all for several ticks, depenetrate
            // along the nearest wall normal. Pure wall-hugging (velocity only
            // into the wall) has no tangent component and never triggers.
            const afterMove = world.get(player, Transform).unwrap();
            const movedX = (afterMove.pos[0] ?? 0) - (position[0] ?? 0);
            const movedZ = (afterMove.pos[2] ?? 0) - (position[2] ?? 0);
            const want = Math.hypot(move.vx, move.vz) * dt;
            const moved = Math.hypot(movedX, movedZ);
            const wedge = probeWall(
              [afterMove.pos[0] ?? 0, afterMove.pos[1] ?? 0, afterMove.pos[2] ?? 0],
              0.7,
              0.1,
            );
            const tangentSpeed = wedge
              ? Math.abs(move.vx * -wedge.nz + move.vz * wedge.nx)
              : 0;
            if (want > 0.04 && tangentSpeed > 3 && moved < 0.004) {
              jamTicks += 1;
              if (jamTicks >= 8 && wedge !== null) {
                physics.teleport(
                  player,
                  vec3.create(
                    (afterMove.pos[0] ?? 0) + wedge.nx * 0.5,
                    (afterMove.pos[1] ?? 0) + 0.02,
                    (afterMove.pos[2] ?? 0) + wedge.nz * 0.5,
                  ),
                );
                jamTicks = 0;
              }
            } else {
              jamTicks = 0;
            }

            // Out of bounds: teleport back to spawn and wipe the movement state
            // so a doomed fall can never leave residual velocity behind.
            const afterFall = world.get(player, Transform).unwrap();
            if ((afterFall.pos[1] ?? 0) < FALL_LIMIT) {
              redeploy('FELL — REDEPLOYED');
              return;
            }
            // Landing cancels the wall clock so a fresh run can start
            // immediately. Only when not rising: the step that launches a
            // slide hop is still reported as grounded, and resetting the jump
            // budget there would swallow the jump you just spent.
            if (grounded && move.vy <= 0) {
              move = { ...move, wallRun: false, wallTime: 0, wallCooldown: 0, jumps: 0 };
            }
          },
        })
        .unwrap();
      yield () => world.removeSystem(FixedUpdate, 'pilot-range-movement').unwrap();

      // --------------------------------------------------------------- camera
      world
        .addSystem(Update, {
          name: 'pilot-range-camera',
          after: [FixedUpdate, 'pilot-range-input'],
          before: [PROPAGATE_TRANSFORMS_SYSTEM],
          queries: [],
          fn: () => {
            const dt = world.getResource(Time).delta;
            // Drive the skinned rig here: this system runs before transform
            // propagation, so the joint Transforms it writes are the ones the
            // skinning pass consumes this same frame.
            advanceAnimationPlayer(world, dt);
            const transform = world.get(player, Transform).unwrap();
            const px = transform.pos[0] ?? 0;
            const py = transform.pos[1] ?? 0;
            const pz = transform.pos[2] ?? 0;
            const slideBlend = move.sliding ? 1 : 0;
            const targetEye = slideBlend === 1 ? EYE_OFFSET_SLIDE : EYE_OFFSET_STAND;
            eyeOffset += (targetEye - eyeOffset) * Math.min(1, 12 * dt);

            // Wall-run bank: roll away from the wall you are running on.
            let targetRoll = 0;
            if (move.wallRun) {
              const sinYaw = Math.sin(yaw);
              const cosYaw = Math.cos(yaw);
              const side = sinYaw * move.wallNormalZ - cosYaw * move.wallNormalX;
              targetRoll = Math.max(-1, Math.min(1, side)) * 0.15;
            }
            roll += (targetRoll - roll) * Math.min(1, 9 * dt);

            // Recoil lives on the camera only: `pitch`/`yaw` stay the pilot's
            // own aim, so when the burst ends the view settles back onto the
            // point you were holding. Both axes, because the pattern sways.
            const recoilProfile = activeSpec(arsenal).recoil;
            recoil = recoverRecoil(recoil, dt, recoilProfile);
            // Ease the camera onto the logical climb rather than delivering a
            // whole shot's rise in one frame. `viewSmooth` is per weapon: the
            // CAR's 0.18 deg is imperceptible either way, whereas the Wingman's
            // 1.7 deg is the difference between "pushed up" and "teleported up".
            recoilView = smoothRecoilView(recoilView, recoil, dt, recoilProfile);
            const euler = quat.eulerY(yaw + recoilView.side);
            const pitchQuat = quat.fromAxisAngle(quat.create(), [1, 0, 0], pitch + recoilView.up);
            const rollQuat = quat.fromAxisAngle(quat.create(), [0, 0, 1], roll);
            const combined = quat.create();
            quatMultiply(combined, euler, pitchQuat);
            quatMultiply(combined, combined, rollQuat);

            // Sprint/slide bob keeps the camera alive without breaking aim.
            const speed = horizontalSpeed(move);
            /**
             * Locomotion state machine.
             *
             * The rig ships Idle / Walk / Run and no strafe pairs, so instead of
             * faking directional blending out of clips that do not exist, the
             * body turns toward its movement vector and always plays "forward".
             * Airborne drops to idle — a run cycle on a player hanging in the
             * air reads as ice skating. Playback rate tracks ground speed so
             * walk and run do not look like the same cycle at the same cadence.
             */
            const animRow = world.get(player, AnimationPlayer);
            if (animRow.ok) {
              const planar = Math.hypot(move.vx, move.vz);
              const airborne = grounded !== true;
              let clipIndex = 0;
              let rate = 1;
              if (!airborne && planar > 5.0) {
                clipIndex = 1;
                rate = Math.min(1.7, Math.max(0.75, planar / 6.5));
              } else if (!airborne && planar > 0.45) {
                clipIndex = 2;
                rate = Math.min(1.5, Math.max(0.6, planar / 2.6));
              }
              if (clipIndex !== animChoice || Math.abs(rate - animRate) > 0.08) {
                animChoice = clipIndex;
                animRate = rate;
                const weights = [0, 0, 0];
                weights[clipIndex] = 1;
                world
                  .set(player, AnimationPlayer, {
                    clips: animRow.value.clips,
                    times: Array.from(animRow.value.times),
                    weights,
                    speeds: [rate, rate, rate],
                    looping: true,
                  })
                  .unwrap();
              }
            }
            const bobTarget = move.sliding ? 0.012 : Math.min(0.03, speed * 0.0026);
            bobPhase += dt * (grounded ? 4 + speed * 1.1 : 2);
            const bob = Math.sin(bobPhase) * bobTarget;
            const eyeY = py + eyeOffset + bob;
            let camX = px;
            let camY = eyeY;
            let camZ = pz;
            if (thirdPerson) {
              // Horizontal pull-back only. Following the full look vector would
              // drive the lens through the floor on a downward aim, whereas the
              // up offset keeps the pilot low-centre in frame.
              const backX = Math.sin(yaw);
              const backZ = Math.cos(yaw);
              const toWall = raycastLevel(
                [px, eyeY, pz],
                [backX, 0, backZ],
                THIRD_PERSON_BACK + THIRD_PERSON_CLEARANCE,
              );
              const reach =
                toWall === null
                  ? THIRD_PERSON_BACK
                  : Math.max(
                      THIRD_PERSON_MIN,
                      Math.min(THIRD_PERSON_BACK, toWall.distance - THIRD_PERSON_CLEARANCE),
                    );
              camX = px + backX * reach;
              camZ = pz + backZ * reach;
              camY = eyeY + THIRD_PERSON_UP;
            }
            world
              .set(camera, Transform, {
                pos: [camX, camY, camZ],
                quat: [combined[0] ?? 0, combined[1] ?? 0, combined[2] ?? 0, combined[3] ?? 1],
              })
              .unwrap();

            // The worldmodel turns toward its movement vector while moving and
            // holds the aim direction when standing. That is what lets a
            // forward-only clip set cover strafing without directional blends.
            if (thirdPerson) {
              const planarYaw = Math.hypot(move.vx, move.vz);
              const targetYaw = planarYaw > 0.45 ? Math.atan2(-move.vx, -move.vz) : yaw;
              let delta = targetYaw - modelYaw;
              while (delta > Math.PI) delta -= Math.PI * 2;
              while (delta < -Math.PI) delta += Math.PI * 2;
              modelYaw += delta * Math.min(1, 12 * dt);
              const bodyQuat = quat.multiply(quat.create(), quat.eulerY(modelYaw), PILOT_RIG_BASE_QUAT);
              world
                .set(rigRoot ?? pilotBody, Transform, {
                  pos: PILOT_BODY_LOCAL_POS,
                  quat: [
                    bodyQuat[0] ?? 0,
                    bodyQuat[1] ?? 0,
                    bodyQuat[2] ?? 0,
                    bodyQuat[3] ?? 1,
                  ],
                  scale: PILOT_RIG_SCALE,
                })
                .unwrap();
            }

            // The lens trails the pilot by a few frames (fov.ts). Writing the
            // raw target here is what made the first step of a run read as a
            // zoom punch: the whole speed kick arrived in one frame.
            // FOV is authored in radians; the settings widget speaks degrees.
            // 73 deg rounds to BASE_FOV, so the default lens is unchanged.
            const baseFov = (playerConfig.settings.fov * Math.PI) / 180;
            fov = approachFov(fov, targetFov(baseFov, speed, move.sliding), dt);
            world.set(camera, Camera, { fov }).unwrap();
          },
        })
        .unwrap();
      yield () => world.removeSystem(Update, 'pilot-range-camera').unwrap();

      // ------------------------------------------------------------- dummy AI
      world
        .addSystem(Update, {
          name: 'pilot-range-dummies',
          after: [FixedUpdate, 'pilot-range-camera'],
          before: [PROPAGATE_TRANSFORMS_SYSTEM],
          queries: [],
          fn: () => {
            const dt = world.getResource(Time).delta;
            hurtTimer = Math.max(0, hurtTimer - dt);
            graceTimer = Math.max(0, graceTimer - dt);
            // A cleared wave waits out its gap before the next one walks in.
            if (round.phase === 'gap') applyRound(tickGap(round, dt));

            // GM "enemy AI off" (the default): the range is quiet. The bodies
            // are still standing there as targets — shootable, and the crosshair
            // readout still works — but nothing tracks, aims, fires or respawns.
            // Turning AI on is a deliberate act in the F1 panel.
            // A player menu freezes the whole range, not just the pilot: an
            // enemy that kept aiming and firing behind an open pause panel is
            // not paused in any meaningful sense.
            if (uiPaused || !gm.enemies || !gm.enemyAi) {
              if (uiPaused) evadeReadout = 1;
              // Death and respawn are scene rules, not AI. A body keeps its
              // countdown with the squad switched off — otherwise a corpse left
              // in a paused range never gets up, and "the dummy comes back after
              // five seconds" quietly becomes a property of the AI switch.
              if (!uiPaused && gm.enemies) {
                for (const dummy of dummies) {
                  if (dummy.alive) continue;
                  dummy.respawnTimer -= dt;
                  if (dummy.respawnTimer <= 0) respawnDummy(dummy);
                }
              }
              return;
            }
            const camTransform = world.get(camera, Transform).unwrap();
            const camX = camTransform.pos[0] ?? 0;
            const camY = camTransform.pos[1] ?? 0;
            const camZ = camTransform.pos[2] ?? 0;

            // Remember where the pilot is. Dummies never aim at this position
            // directly — they read it back a fraction of a second later, which
            // is what makes a moving pilot hard to hit and a still one easy.
            simTime += dt;
            pilotTrack.push({ t: simTime, p: [camX, camY, camZ] });
            let stale = 0;
            while (
              stale < pilotTrack.length - 2 &&
              pilotTrack[stale]!.t < simTime - PILOT_TRACK_WINDOW
            ) {
              stale += 1;
            }
            if (stale > 0) pilotTrack.splice(0, stale);

            // The pilot silhouette is the same for every dummy this frame.
            const silhouette = pilotSamples([camX, camY, camZ]);
            const posture = postureFactor(pilotMobility());
            // HUD figure: the tracking multiplier at a typical reaction time.
            const hudRead =
              sampleTrack(pilotTrack, simTime - (AIM_LAG_MIN + AIM_LAG_MAX) / 2) ?? [camX, camY, camZ];
            evadeReadout = lagFactor(leadError(hudRead, [camX, camY, camZ])) * posture;
            // Two dummies may fire at once this frame; the rest keep aiming,
            // so the squad applies pressure in turns instead of one volley.
            let fireTokens = ENEMY_FIRE_TOKENS;

            for (const dummy of dummies) {
              // Respawn is handled above, with or without the AI switch.
              if (!dummy.alive) continue;
              // Fire budget for this frame, shared by the squad (see
              // ENEMY_FIRE_TOKENS).
              dummy.fireTimer = Math.max(0, dummy.fireTimer - dt);
              if (dummy.alertTurn > 0) dummy.alertTurn = Math.max(0, dummy.alertTurn - dt);
              if (dummy.muzzleTimer > 0) {
                dummy.muzzleTimer = Math.max(0, dummy.muzzleTimer - dt);
                if (dummy.muzzleTimer === 0) {
                  world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
                }
              }
              if (dummy.tracerTimer > 0) {
                dummy.tracerTimer = Math.max(0, dummy.tracerTimer - dt);
                if (dummy.tracerTimer === 0) hideTracer(dummy);
                else stepIncomingTracer(dummy, dt);
              }

              const eyeY = dummy.feet[1] + ENEMY_EYE_HEIGHT * dummy.bodyScale;
              // This dummy's read on the pilot: its own reaction time stale.
              const read = sampleTrack(pilotTrack, simTime - dummy.aimLag) ?? [camX, camY, camZ];
              const lag = leadError(read, [camX, camY, camZ]);
              const evade = lagFactor(lag) * posture;

              // Range and facing: range is about the pilot now, facing is about
              // the pilot the dummy thinks it is looking at, so the body visibly
              // trails a moving target.
              const distance = Math.max(
                1e-4,
                Math.hypot(camX - dummy.feet[0], camY - eyeY, camZ - dummy.feet[2]),
              );
              // Perception: three gates, in cost order. Range first (cheapest),
              // then the view cone, and only then the occlusion rays. Before the
              // cone existed a dummy saw through the back of its own head, so
              // flanking did nothing.
              const inRange = distance <= ENEMY_SIGHT_RANGE;
              const inCone =
                inRange &&
                inViewCone(
                  dummy.yaw,
                  [dummy.feet[0], eyeY, dummy.feet[2]],
                  [camX, camY - 0.45, camZ],
                  ENEMY_FOV_HALF_H,
                  ENEMY_FOV_HALF_V,
                );
              const sight = inCone
                ? enemySightAt([dummy.feet[0], eyeY, dummy.feet[2]], silhouette)
                : {
                    from: [dummy.feet[0], eyeY, dummy.feet[2]] as const,
                    visible: false,
                    point: null,
                    count: 0,
                  };
              const sees = inCone && sight.visible && sight.point !== null;
              dummy.sees = sees;
              // The remembered point is where the pilot actually stood when the
              // look landed — not the lagged shooting read. A memory that is
              // already 0.2 s stale before it is even stored is a memory that
              // keeps pointing at the pilot instead of behind him.
              if (sees) dummy.lastSeen = [camX, camY - 0.45, camZ];

              // ---- behaviour state ---------------------------------------
              // A dummy that has never seen the pilot is scenery. The first
              // sighting costs a reaction beat, losing sight sends it to the
              // last known spot for a few seconds — that is the difference
              // between a turret and an enemy.
              switch (dummy.state) {
                case 'idle':
                  if (sees && hp > 0) {
                    dummy.state = 'alert';
                    // How long it takes to decide this is a pilot depends on
                    // how good the look is: a full silhouette up close is one
                    // reaction beat, a sliver at 40 m is three.
                    dummy.alertTimer =
                      acquireTime(visibilityScore(sight.count, distance, ENEMY_SIGHT_RANGE), ENEMY_ALERT_TIME) *
                      (1.4 - 0.6 * evade);
                  }
                  break;
                case 'alert':
                  dummy.alertTimer = Math.max(0, dummy.alertTimer - dt);
                  if (sees && dummy.alertTimer === 0) {
                    dummy.state = 'engage';
                    // Fresh contact: tell the team. One call per transition,
                    // not per frame.
                    shareContact(dummy);
                  } else if (!sees) {
                    dummy.state = 'search';
                    dummy.searchTimer = ENEMY_SEARCH_TIME;
                  }
                  break;
                case 'engage':
                  if (sees) {
                    dummy.lostTimer = 0;
                  } else {
                    dummy.lostTimer += dt;
                    if (dummy.lostTimer >= ENEMY_LOSE_TIME) {
                      dummy.state = 'search';
                      dummy.searchTimer = ENEMY_SEARCH_TIME;
                      dummy.lostTimer = 0;
                    }
                  }
                  break;
                case 'search':
                  dummy.searchTimer = Math.max(0, dummy.searchTimer - dt);
                  if (sees) {
                    dummy.state = 'engage';
                    dummy.lostTimer = 0;
                    shareContact(dummy);
                  } else if (dummy.searchTimer === 0) {
                    dummy.state = 'idle';
                    dummy.lastSeen = null;
                  }
                  break;
              }

              // ---- movement ------------------------------------------------
              // Position first, facing second: the body walks to the range it
              // wants to fight at (or to the last known spot, or along its
              // patrol), and only then decides where to look.
              const prevX = dummy.feet[0];
              const prevZ = dummy.feet[2];
              stepDummyMovement(dummy, dt, sees, distance, camX, camZ);
              const walkedX = dummy.feet[0] - prevX;
              const walkedZ = dummy.feet[2] - prevZ;
              const walkYaw =
                Math.hypot(walkedX, walkedZ) > 1e-3
                  ? Math.atan2(-walkedX, -walkedZ)
                  : null;

              // Where the body looks. The rule is "tethered to sight": with
              // eyes on the pilot it faces the shot, otherwise it only ever
              // turns as fast as a body walking to a remembered spot — and if
              // it is standing still, it does not turn at all. Facing the
              // remembered point at full speed was what made flanking
              // impossible: the head followed the pilot around his own back,
              // so the view cone was decorative.
              const facing = desiredFacing({
                state: dummy.state,
                sees,
                read,
                lastSeen: dummy.lastSeen,
                walkYaw,
                spawnYaw: dummy.spawnYaw,
                self: [dummy.feet[0], dummy.feet[2]],
                urgent: dummy.alertTurn > 0,
              });
              // Firing alignment keeps its own target: the frame the round is
              // let go, the barrel has to be on the pilot's stale read whether
              // or not the body was allowed to turn this frame.
              const aimYaw = Math.atan2(-(read[0] - dummy.feet[0]), -(read[2] - dummy.feet[2]));
              if (facing !== null) {
                // Turret speed carries the same tracking penalty as the shot:
                // 0.6x turn rate for a wall run, full rate for a standing pilot.
                // Blind turns are a slow sweep, patrol turns a stroll; only a
                // body with eyes on the pilot gets the full tracking rate.
                const scale = facing.blind
                  ? ENEMY_BLIND_TURN_SCALE
                  : dummy.state === 'idle'
                    ? ENEMY_PATROL_TURN_SCALE
                    : 1;
                const trackRate =
                  ENEMY_TURN_RATE * scale * dummy.kit.turnScale * (0.6 + 0.4 * evade);
                dummy.yaw = turnToward(dummy.yaw, facing.yaw, trackRate * dt);
              }
              const yawQuat = quat.eulerY(dummy.yaw);
              world
                .set(dummy.root, Transform, {
                  pos: [dummy.feet[0], dummy.feet[1], dummy.feet[2]],
                  quat: [yawQuat[0] ?? 0, yawQuat[1] ?? 0, yawQuat[2] ?? 0, yawQuat[3] ?? 1],
                })
                .unwrap();

              // ---- reload --------------------------------------------------
              if (dummy.reloadTimer > 0) {
                dummy.reloadTimer = Math.max(0, dummy.reloadTimer - dt);
                if (dummy.reloadTimer === 0) {
                  dummy.ammo = dummy.weapon.magazine;
                  dummy.burstLeft = dummy.kit.burst;
                }
              }

              // ---- fire ----------------------------------------------------
              // Only the engage state pulls the trigger, and only when the pilot
              // is visible *this frame*: no line of sight, no round. Firing at a
              // remembered position looked like wall-hacking — the pilot ducked
              // behind cover and still ate a burst.
              if (dummy.state !== 'engage' || !sees) continue;
              // The staging area behind the gate is a safe room, not a shooting
              // gallery. Grunts still see the pilot, track it and walk up to the
              // gate — they just do not fire across it, so a round never opens
              // with four bursts landing on a pilot who has not moved yet. Step
              // past the gate and the ceasefire is over.
              if (round.mode === 'run' && camZ > STAGING_GATE_Z) continue;
              if (hp <= 0 || graceTimer > 0) continue;
              if (distance > ENEMY_RANGE) continue;
              if (Math.abs(angleDelta(dummy.yaw, aimYaw)) > ENEMY_ALIGN_TOLERANCE) continue;
              if (dummy.fireTimer > 0 || dummy.reloadTimer > 0) continue;
              if (dummy.ammo <= 0) {
                dummy.reloadTimer = dummy.weapon.reloadTime;
                continue;
              }
              // Wait your turn: the squad shares a small fire budget so the
              // player is not deleted by four simultaneous bursts.
              if (fireTokens <= 0) continue;

              // The barrel is only a trusted origin while it is out of the
              // geometry: pressed against a wall it ends up inside the wall, and
              // a ray that starts inside a box reports no hit at all.
              const eyePoint: readonly [number, number, number] = [dummy.feet[0], eyeY, dummy.feet[2]];
              const muzzle = enemyMuzzle(dummy.feet, dummy.yaw, dummy.bodyScale);
              const from = sightClear(eyePoint, muzzle) ? muzzle : eyePoint;

              // The round is fired into a small area around the *remembered*
              // point, not at the pilot: stand still and that area is on you,
              // move and the whole burst lands behind you.
              const spread = aimSpread(distance);
              const aim: readonly [number, number, number] = [
                read[0] + (Math.random() * 2 - 1) * spread,
                read[1] + (Math.random() * 2 - 1) * spread * 0.55,
                read[2] + (Math.random() * 2 - 1) * spread,
              ];
              // The aim point can sit behind the cover the pilot just ducked
              // behind even while a sliver of them is still exposed. Do not
              // spend the round on the wall: hold fire instead.
              if (!sightClear(from, aim)) continue;
              fireTokens -= 1;

              const ex = aim[0] - from[0];
              const ey = aim[1] - from[1];
              const ez = aim[2] - from[2];
              const len = Math.max(1e-4, Math.hypot(ex, ey, ez));
              const dir: readonly [number, number, number] = [ex / len, ey / len, ez / len];
              // Same resolver the player's gun uses: the round stops on the
              // pilot, on cover, or nothing at all — never on a dice roll.
              const shot = resolveShot(from, dir, [{ kind: 'pilot', camera: [camX, camY, camZ] }]);
              const end: readonly [number, number, number] =
                shot !== null
                  ? shot.point
                  : [
                      from[0] + dir[0] * 60,
                      from[1] + dir[1] * 60,
                      from[2] + dir[2] * 60,
                    ];
              showTracer(dummy, from, end);

              // Cadence comes from the weapon table, not a dummy-only constant:
              // three-round bursts at the gun's own fire interval, then a
              // re-aim pause.
              dummy.ammo -= 1;
              dummy.burstLeft -= 1;
              if (dummy.burstLeft <= 0) {
                dummy.fireTimer =
                  ENEMY_BURST_PAUSE_MIN + Math.random() * (ENEMY_BURST_PAUSE_MAX - ENEMY_BURST_PAUSE_MIN);
                dummy.burstLeft = dummy.kit.burst;
              } else {
                dummy.fireTimer = dummy.weapon.fireInterval * (0.9 + Math.random() * 0.4);
              }
              dummy.muzzleTimer = ENEMY_MUZZLE_TIME;
              world.set(dummy.muzzle, Transform, { scale: [0.18, 0.18, 0.34] }).unwrap();

              // Pan + distance falloff, so four dummies read as four threats
              // instead of one mono rifle buried under the player's own.
              post({
                channel: HUD_CHANNEL,
                sfx: 'enemyfire',
                sfxPan: panFor(dummy.feet, camX, camZ),
                sfxGain: 0.45 + 0.55 * Math.max(0, 1 - distance / ENEMY_RANGE),
              });
              // Damage uses the same weapon table as the player's gun; a miss
              // is a real miss (the tracer sails past), and GM damage of 0
              // still fires and sounds but costs nothing.
              if (shot !== null && shot.targetIndex === 0 && gm.enemyDamage > 0) {
                const damage = roundDamage(dummy.weapon, gm.enemyDamage, shot.zone === 'head');
                damagePlayer(damage, bearingFor(dummy.feet, camX, camZ));
              }
            }
          },
        })
        .unwrap();
      yield () => world.removeSystem(Update, 'pilot-range-dummies').unwrap();

      // ------------------------------------------------------- view model/HUD
      world
        .addSystem(Update, {
          name: 'pilot-range-viewmodel',
          after: [FixedUpdate, 'pilot-range-camera'],
          before: [PROPAGATE_TRANSFORMS_SYSTEM],
          queries: [],
          fn: () => {
            const dt = world.getResource(Time).delta;
            const speed = horizontalSpeed(move);
            const sprintTarget = intent.sprint && grounded ? 1 : 0;
            sprintBlend += (sprintTarget - sprintBlend) * Math.min(1, 8 * dt);
            recoilKick *= Math.exp(-11 * dt);
            if (muzzleTimer > 0) muzzleTimer = Math.max(0, muzzleTimer - dt);
            if (impactTimer > 0) {
              impactTimer = Math.max(0, impactTimer - dt);
              if (impactTimer === 0) {
                world.set(impact, Transform, { scale: [0, 0, 0] }).unwrap();
              }
            }
            // Outgoing rounds keep flying even while a menu owns the input:
            // the streaks are world-space visuals, not game state.
            stepTracers(dt);
            // ---- frag grenades: ballistic flight, bounce, detonate ----------
            // Every live body is simulated: two frags in the air at once fly,
            // bounce and blow up independently.
            for (const live of fragPool) {
              if (!live.active) continue;
              live.vel[1] -= 20 * dt;
              live.pos[0] += live.vel[0] * dt;
              live.pos[1] += live.vel[1] * dt;
              live.pos[2] += live.vel[2] * dt;
              // Ground bounce: reflect the vertical speed, bleed the rest, so
              // the grenade skitters like a real frag instead of sliding.
              const down = raycastLevel([live.pos[0], live.pos[1], live.pos[2]], [0, -1, 0], 0.2);
              if (down !== null && live.vel[1] < 0) {
                live.pos[1] = down.point[1] + 0.09;
                live.vel[1] = -live.vel[1] * 0.35;
                live.vel[0] *= 0.55;
                live.vel[2] *= 0.55;
              }
              live.fuse -= dt;
              world
                .set(live.node, Transform, {
                  pos: [live.pos[0], live.pos[1], live.pos[2]],
                  scale: [0.09, 0.09, 0.09],
                })
                .unwrap();
              if (live.fuse <= 0) {
                live.active = false;
                world.set(live.node, Transform, { scale: [0, 0, 0] }).unwrap();
                detonateFrag([live.pos[0], live.pos[1], live.pos[2]]);
              }
            }
            if (boomTimer > 0) {
              boomTimer = Math.max(0, boomTimer - dt);
              if (boomTimer === 0) {
                world.set(boomNode, Transform, { scale: [0, 0, 0] }).unwrap();
              }
            }
            if (stimTimer > 0) stimTimer = Math.max(0, stimTimer - dt);
            if (stimCd > 0) stimCd = Math.max(0, stimCd - dt);
            if (ultTimer > 0) ultTimer = Math.max(0, ultTimer - dt);
            const swayX = Math.sin(bobPhase * 0.5) * 0.004 * Math.min(1, speed / 6);
            const swayY = Math.cos(bobPhase) * 0.003 * Math.min(1, speed / 6);
            // Lower and cant the weapon while sprinting, kick it back on fire.
            // The rest pose is the active gun's: the pistol sits closer and
            // higher than the rifle, so a swap also moves the anchor.
            const rest = activeSpec(arsenal).rest;
            const lowered = sprintBlend * 0.06;
            const cant = sprintBlend * 0.28;
            const rotation = quat.fromAxisAngle(quat.create(), [0, 0, 1], cant);
            world
              .set(gun, Transform, {
                pos: [
                  rest[0] + swayX,
                  rest[1] + swayY - lowered,
                  rest[2] + recoilKick,
                ],
                quat: [rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0, rotation[3] ?? 1],
              })
              .unwrap();
            // Only the drawn gun's flash is scaled up; the stowed one stays at
            // zero so a swap mid-burst cannot leave a plume floating in frame.
            const flash = activeSpec(arsenal).muzzleFlash;
            const flashOn = muzzleTimer > 0;
            const active = arsenal.active;
            world
              .set(muzzle, Transform, {
                // Flash sized for the CAR's slim barrel: the box-rifle numbers
                // (0.09 x 0.2) put a 10 cm plume on a 3 cm muzzle and read as a
                // fireball at the new, closer weapon distance.
                scale: flashOn && active === 'car' ? [flash[0], flash[1], flash[2]] : STOWED,
              })
              .unwrap();
            world
              .set(muzzleWingman, Transform, {
                scale: flashOn && active === 'wingman' ? [flash[0], flash[1], flash[2]] : STOWED,
              })
              .unwrap();

            // HUD stream. The presentation realm owns the DOM; this realm only
            // publishes facts over the host port.
            if (move.lastWallKick) post({ channel: HUD_CHANNEL, sfx: 'wallkick' });
            else if (move.jumps > prevJumps) post({ channel: HUD_CHANNEL, sfx: move.jumps === 1 ? 'jump' : 'doublejump' });
            if (move.lastWallAttach) post({ channel: HUD_CHANNEL, sfx: 'wallattach' });
            if (!prevGrounded && grounded) post({ channel: HUD_CHANNEL, sfx: 'land' });
            prevJumps = move.jumps;
            prevGrounded = grounded;

            hudTimer += dt;
            if (damageTimer > 0) damageTimer = Math.max(0, damageTimer - dt);
            if (hudTimer >= HUD_INTERVAL) {
              hudTimer = 0;
              const state = move.wallRun ? 'wallrun' : move.sliding ? 'slide' : grounded ? 'ground' : 'air';
              const pilotPos = world.get(player, Transform).unwrap();
              const target = aimTarget();
              // Debug readout for the aim model: 1.00 = the dummies are looking
              // right at the pilot, ~0.2 = they are shooting at where it was.
              const evade = Math.round(evadeReadout * 100) / 100;
              post({
                channel: HUD_CHANNEL,
                speed: Math.round(speed * 10) / 10,
                state,
                ammo: activeAmmo(arsenal),
                magazine: activeSpec(arsenal).magazine,
                weapon: arsenal.active,
                drawTime: Math.round(drawTimer * 100) / 100,
                sprint: sprintOn,
                reloading: reloadTimer > 0,
                jumps: move.jumps,
                hit: hitTick > 0,
                hitHead,
                // Vitals + last damage popup.
                hp: Math.round(hp),
                maxHp: Math.round(bonuses.maxHp),
                kills,
                // Steady run readout: "WAVE 2/3 · 5 LEFT". Recomputed every
                // tick so the remaining count drops the frame a body falls.
                wave: isRoundOver(round) ? '' : waveLabel(round, aliveCount()),
                // Progression echoed from the realm so the skill panel shows the
                // authoritative XP, not a local guess.
                xp: playerConfig.xp,
                level: levelFor(playerConfig.xp),
                paused: uiPaused,
                hurt: hurtTimer > 0,
                hurtDir: hurtTimer > 0 ? Math.round(lastHurtDir) : undefined,
                dmg: damageTimer > 0 ? Math.round(lastDamage * 10) / 10 : 0,
                dmgZone: damageTimer > 0 ? lastHitZone : undefined,
                // Target readout under the crosshair.
                targetName: target?.name ?? '',
                targetHp: target?.hp ?? 0,
                targetMax: gm.enemyHp,
                targetZone: target?.zone,
                // Debug coordinates for headless probes (slide gate etc.).
                posX: Math.round((pilotPos.pos[0] ?? 0) * 100) / 100,
                posY: Math.round((pilotPos.pos[1] ?? 0) * 100) / 100,
                posZ: Math.round((pilotPos.pos[2] ?? 0) * 100) / 100,
                evade,
                // Camera heading in whole degrees (0..359). Debug + probe
                // readout: makes an unexpected turn visible as a number.
                hdg: ((Math.round((yaw * 180) / Math.PI) % 360) + 360) % 360,
                // Recoil state in degrees + the cone the next round inherits.
                // Debug-only (and probe-readable): the climb is what proves a
                // burst actually costs you the target.
                recoilUp: Math.round(recoilDegrees(recoil)[0] * 100) / 100,
                recoilSide: Math.round(recoilDegrees(recoil)[1] * 100) / 100,
                // What the camera actually points at: identical to `recoilUp`
                // at rest, lagging it for the few frames a kick takes to ease in.
                recoilViewUp: Math.round(recoilDegrees(recoilView)[0] * 100) / 100,
                spread: Math.round(((recoil.bloom * mobilityCone() * 180) / Math.PI) * 100) / 100,
                // Lens value in degrees, also debug-only: a one-frame FOV step
                // shows up here as a jump between two HUD ticks.
                fov: Math.round(((fov * 180) / Math.PI) * 10) / 10,
                // GM state echoed back so the panel always shows the live
                // numbers rather than whatever it last sent.
                gmEnemies: gm.enemies,
                gmEnemyAi: gm.enemyAi,
                gmPlayerDamage: gm.playerDamage,
                gmEnemyDamage: gm.enemyDamage,
                gmEnemyHp: gm.enemyHp,
                // Abilities: seconds left / cooldown / charge percent / count.
                stim: Math.round(stimTimer * 10) / 10,
                stimCd: Math.round(stimCd * 10) / 10,
                ult: Math.round(ultCharge * 100),
                ultLeft: Math.round(ultTimer * 10) / 10,
                frags,
                // Progress toward the next grenade, 0..1. The HUD fills the
                // spent segment from the bottom with it.
                fragRegen: frags >= FRAG_CARRIED ? 1 : Math.min(1, fragRegen / FRAG_REGEN_TIME),
                // Hold-to-throw: armed while G is held (no charge — aiming only).
                fragArmed,
                // Minimap blips: enemy positions in pilot-local space. `r` is
                // metres right of the pilot, `f` metres ahead — the HUD only
                // scales and clamps, the projection stays owned here.
                blips: gm.enemies
                  ? dummies
                      .filter((dummy) => dummy.alive)
                      .map((dummy) => {
                        const dx = dummy.feet[0] - pilotPos.pos[0];
                        const dz = dummy.feet[2] - pilotPos.pos[2];
                        const sinYaw = Math.sin(yaw);
                        const cosYaw = Math.cos(yaw);
                        return {
                          r: Math.round((dx * cosYaw - dz * sinYaw) * 10) / 10,
                          f: Math.round((-dx * sinYaw - dz * cosYaw) * 10) / 10,
                        };
                      })
                  : [],
                // Perception state, facing and line of sight per dummy, spawn
                // order ("state@yawDeg@sees"). The HUD shows none of it; probes
                // read it so the view cone and the no-LOS-no-shot rule can be
                // checked against what the AI actually believes.
                enemyStates: dummies
                  .map(
                    (dummy) =>
                      `${dummy.state}@${Math.round(((dummy.yaw * 180) / Math.PI + 360) % 360)}@${
                        dummy.alive && dummy.sees ? 1 : 0
                      }`,
                  )
                  .join(','),
                // Static per body: which kit it came from and what that kit's
                // health ceiling is. Probes use it to prove the three threat
                // profiles actually differ instead of trusting the spawn table.
                enemyKits: dummies
                  .map(
                    (dummy) =>
                      `${dummy.archetype}:${Math.round(gm.enemyHp * dummy.kit.hpScale)}`,
                  )
                  .join(','),
                // Live health per body ("80/100"). The target panel only ever
                // tracks what the crosshair is on, which is useless for
                // "did the corpse's owner come back" style questions.
                enemyHealth: dummies
                  .map(
                    (dummy) =>
                      `${dummy.alive ? dummy.hp : 0}/${Math.round(gm.enemyHp * dummy.kit.hpScale)}`,
                  )
                  .join(','),
              });
              if (hitTick > 0) {
                hitTick -= 1;
                if (hitTick === 0) hitHead = false;
              }
            }
          },
        })
        .unwrap();
      yield () => world.removeSystem(Update, 'pilot-range-viewmodel').unwrap();

      const unregisterRead = host.gameProjection?.registerRead({
        id: 'pilot-range.player',
        title: 'Pilot state',
        description: 'Movement mode, velocity, ammunition and camera angles.',
        read: (): PilotReadout => {
          const transform = world.get(player, Transform).unwrap();
          const controller = world.get(player, CharacterController).unwrap();
          return {
            position: [transform.pos[0] ?? 0, transform.pos[1] ?? 0, transform.pos[2] ?? 0],
            velocity: [move.vx, move.vy, move.vz],
            grounded: controller.grounded === true,
            sliding: move.sliding,
            wallRun: move.wallRun,
            evade: evadeReadout,
            fov: (fov * 180) / Math.PI,
            jumps: move.jumps,
            ammo: activeAmmo(arsenal),
            reloading: reloadTimer > 0,
            hp,
            kills,
            dummies: dummies.map((dummy) => ({
              name: dummy.name,
              hp: dummy.hp,
              alive: dummy.alive,
            })),
          };
        },
      });
      if (unregisterRead !== undefined) yield unregisterRead;

      /** What the crosshair is on right now, for the HUD target readout. */
      function aimTarget(): { readonly name: string; readonly hp: number; readonly zone: HitZone } | null {
        if (!gm.enemies) return null;
        const transform = world.get(camera, Transform).unwrap();
        const origin = [
          transform.pos[0] ?? 0,
          transform.pos[1] ?? 0,
          transform.pos[2] ?? 0,
        ] as const;
        // The reticle sits at screen centre, i.e. on the camera, which carries
        // the recoil - so the readout has to look down the same raised barrel
        // or it reports the target you were on before the burst started.
        const readPitch = pitch + recoilView.up;
        const readYaw = yaw + recoilView.side;
        const cosPitch = Math.cos(readPitch);
        const direction = [
          -Math.sin(readYaw) * cosPitch,
          Math.sin(readPitch),
          -Math.cos(readYaw) * cosPitch,
        ] as const;
        const levelHit = raycastLevel(origin, direction);
        let bestDistance = levelHit === null ? Number.POSITIVE_INFINITY : levelHit.distance;
        let best: { name: string; hp: number; zone: HitZone } | null = null;
        for (const dummy of dummies) {
          if (!dummy.alive) continue;
          const hit = raycastEnemy(
            origin,
            direction,
            dummy.feet,
            dummy.yaw,
            undefined,
            dummy.bodyScale,
          );
          if (hit === null || hit.distance >= bestDistance) continue;
          bestDistance = hit.distance;
          best = { name: dummy.name, hp: dummy.hp, zone: hit.zone };
        }
        return best;
      }

      /**
       * Cone multiplier from how the pilot is moving.
       *
       * This is the bargain the movement kit is built around: run flat out and
       * you pay for it, but a pilot on a wall or in a slide pays almost
       * nothing. Without this, spraying from a standstill was exactly as
       * accurate as strafing across a wall, so the fast line was pure risk —
       * the movement was decoration. Values scale the weapon's authored bloom,
       * so a Wingman stays tighter than a CAR everywhere.
       */
      function mobilityCone(): number {
        if (move.wallRun || move.sliding) return 0.3;
        if (!grounded) return 1.1;
        return horizontalSpeed(move) > MOVE.sprintSpeed * 0.82 ? 1.35 : 1;
      }

      /**
       * How much of a shot's climb the pilot actually eats, given how it moves.
       *
       * The cone multiplier above only stops the *spread*; a wall run also has
       * to plant the gun, or the sight walks off the target three rounds into a
       * burst and the wall line is no better than standing still.
       */
      function mobilityStability(): number {
        return move.wallRun || move.sliding ? 0.55 : 1;
      }

      function fire(): void {
        const spec = activeSpec(arsenal);
        arsenal = consumeRound(arsenal);
        hitTick = 2;
        // A pistol and a rifle do not sound alike. The CAR keeps the synth
        // crack (it is a rapid-fire loop of short noise bursts, cheap to build);
        // the Wingman plays its recorded sample, which carries the report and
        // the distance tail that a 0.09s burst cannot fake.
        post({ channel: HUD_CHANNEL, sfx: spec.id === 'wingman' ? 'wingmanfire' : 'fire' });
        fireTimer = spec.fireInterval;
        muzzleTimer = MUZZLE_FLASH_TIME;
        // Same multiplier the HUD is told about, so the reticle gap and the
        // round's actual cone can never disagree.
        const cone = recoil.bloom * mobilityCone();
        // The round leaves before the muzzle climbs: read the climb the shot is
        // actually fired into, then kick. Doing it the other way round put the
        // bullet on the post-kick aim - invisible for the CAR's 0.18 deg, but at
        // the Wingman's 1.7 deg per shot it threw every round ~30 cm high at
        // 10 m, i.e. over the head the player was aiming at.
        // This reads the *smoothed* climb on purpose: that is where the reticle
        // is drawn, so the ray and the sight can never disagree, even while the
        // camera is still easing onto a fresh kick.
        const climbUp = recoilView.up;
        const climbSide = recoilView.side;
        const beforeKick = recoil;
        const kicked = kickRecoil(beforeKick, Math.random() * 2 - 1, spec.recoil);
        const stability = mobilityStability();
        recoil =
          stability < 1
            ? {
                ...kicked,
                up: beforeKick.up + (kicked.up - beforeKick.up) * stability,
                side: beforeKick.side + (kicked.side - beforeKick.side) * stability,
              }
            : kicked;
        // Reflex flattens the climb: scale the whole state (up, side and the
        // bloom that feeds the cone) so the reticle and the ray stay in step.
        if (bonuses.recoilScale !== 1) {
          recoil = {
            shots: recoil.shots,
            up: recoil.up * bonuses.recoilScale,
            side: recoil.side * bonuses.recoilScale,
            idle: recoil.idle,
            bloom: recoil.bloom * bonuses.recoilScale,
          };
        }
        recoilKick += (spec.automatic ? 0.035 : 0.05) * bonuses.recoilScale;
        // Spread is applied to the RAY only, never to the camera: the reticle
        // stays where you put it, and the miss is what you feel at range.
        const [spreadYaw, spreadPitch] = bloomOffset(cone, Math.random(), Math.random());
        const aimYaw = yaw + climbSide + spreadYaw;
        const aimPitch = pitch + climbUp + spreadPitch;
        const cosPitch = Math.cos(aimPitch);
        const direction = [
          -Math.sin(aimYaw) * cosPitch,
          Math.sin(aimPitch),
          -Math.cos(aimYaw) * cosPitch,
        ] as const;
        const transform = world.get(camera, Transform).unwrap();
        // A shot is the loudest thing the pilot does: every dummy inside the
        // radius now knows roughly where the pilot is.
        hearNoise(transform.pos[0] ?? 0, transform.pos[2] ?? 0, HEAR_FIRE_RADIUS);
        const origin = [
          transform.pos[0] ?? 0,
          transform.pos[1] ?? 0,
          transform.pos[2] ?? 0,
        ] as const;

        // Nearest surface wins between the level and the dummies, so a dummy
        // behind a wall (or behind another dummy) never eats a shot. The rule
        // lives in gameplay/shoot.ts, which enemy fire calls too — both sides
        // of the fight resolve a round exactly the same way.
        // With the GM enemy switch off there are no targets at all, so a shot
        // hits geometry instead of an invisible hitbox.
        const candidates = gm.enemies ? dummies.filter((dummy) => dummy.alive) : [];
        const shot = resolveShot(
          origin,
          direction,
          candidates.map((dummy) => ({
            kind: 'dummy' as const,
            feet: dummy.feet,
            yaw: dummy.yaw,
            // Same silhouette the HUD's aim readout tests, so the target panel
            // and the round can never disagree about a heavy's 1.1x body.
            scale: dummy.bodyScale,
          })),
        );
        if (shot === null) return;
        const distance = shot.distance;
        const point = shot.point;
        const nx = shot.nx;
        const ny = shot.ny;
        const nz = shot.nz;
        const victim = shot.targetIndex >= 0 ? candidates[shot.targetIndex] ?? null : null;
        const zone: HitZone = shot.zone;
        // Probe-only: what the round actually resolved against. Kept on the HUD
        // bus so a headless probe can tell "missed the body" from "a wall ate
        // it" without guessing from damage numbers.
        {
          const levelDbg = raycastLevel(origin, direction);
          post({
            channel: HUD_CHANNEL,
            shotDebug: `t${shot.targetIndex} d${shot.distance.toFixed(1)} L${levelDbg === null ? '-' : levelDbg.distance.toFixed(1)} n${candidates.length} oy${origin[1].toFixed(2)} dir${direction[1].toFixed(3)}`,
          });
        }
        if (point === null) return;

        // Keep the impact readable at range: a fixed 5 cm spark is a couple of
        // pixels past 30 m, so the marker scales with distance.
        const size = Math.min(0.6, Math.max(0.07, distance * 0.012));
        // The spark is a camera-facing card, so it takes the camera's rotation
        // plus a random roll around the view axis: without the billboard it is
        // edge-on from most angles, and without the roll every hit wears the
        // same sprite.
        const spin = quat.fromAxisAngle(quat.create(), [0, 0, 1], Math.random() * Math.PI * 2);
        const sparkRot = quat.create();
        quatMultiply(sparkRot, transform.quat, spin);
        // The verdict was already delivered (damage and the hit tick above are
        // hitscan-instant, Titanfall 2 style); the *visuals* now fly. The
        // tracer streaks from the muzzle at the weapon's own bullet speed and
        // only when its head reaches the hit point does the spark appear, so
        // the effect never outruns its own bullet.
        launchTracer(
          muzzleWorld(),
          direction,
          distance,
          spec.bulletSpeed,
          {
            point,
            nx,
            ny,
            nz,
            size,
            quat: [sparkRot[0] ?? 0, sparkRot[1] ?? 0, sparkRot[2] ?? 0, sparkRot[3] ?? 1],
          },
        );

        if (victim === null) return;
        // The weapon's own scale and head multiplier decide the number: the GM
        // panel stays the base, the Wingman multiplies it (55 / 110 at base 20).
        // Deadeye scales the base damage; rank 0 is a no-op.
        const damage = roundDamage(
          spec,
          gm.playerDamage * bonuses.damage * (ultTimer > 0 ? 2 : 1),
          zone === 'head',
        );
        victim.hp = applyDamage(victim.hp, damage);
        lastDamage = damage;
        lastHitZone = zone;
        damageTimer = DAMAGE_POP_TIME;
        hitHead = zone === 'head';
        hitTick = 4;
        post({ channel: HUD_CHANNEL, sfx: zone === 'head' ? 'headshot' : 'hit' });
        postDamagePop(point, damage, zone === 'head');
        if (victim.hp === 0) killDummy(victim);
        // A round that does not kill still tells the body where it came from.
        else alertDummy(victim, origin[0], origin[2]);
      }

      /**
       * Damage number at the hit point.
       *
       * Sent as its own message the instant the round lands instead of riding
       * the 12 Hz HUD snapshot: a popup that appears 80 ms after the shot reads
       * as lag, and the state stream would re-send the same number every tick.
       * The realm projects here because only this side owns the camera; the HUD
       * receives a screen percentage and nothing else.
       */
      function postDamagePop(
        point: readonly [number, number, number],
        damage: number,
        head: boolean,
      ): void {
        const camData = world.get(camera, Camera).unwrap();
        const camTransform = world.get(camera, Transform).unwrap();
        const eye: readonly [number, number, number] = [
          camTransform.pos[0] ?? 0,
          camTransform.pos[1] ?? 0,
          camTransform.pos[2] ?? 0,
        ];
        const basis = viewBasis(camTransform.quat ?? [0, 0, 0, 1]);
        const screen = projectToScreen(eye, basis, point, camData.fov, camData.aspect);
        popSeq += 1;
        post({
          channel: HUD_CHANNEL,
          pops: [{ id: popSeq, x: screen.x, y: screen.y, value: damage, head }],
        });
      }

      /**
       * Frag detonation: radial damage around the blast point with distance
       * falloff, an amber flash billboarded at the blast, and a boom on the
       * HUD bus. Kills here feed the core charge exactly like gun kills.
       */
      function detonateFrag(blast: readonly [number, number, number]): void {
        const camT = world.get(camera, Transform).unwrap();
        const camQuat = camT.quat ?? [0, 0, 0, 1];
        world
          .set(boomNode, Transform, {
            pos: [blast[0], blast[1] + 0.35, blast[2]],
            quat: [camQuat[0] ?? 0, camQuat[1] ?? 0, camQuat[2] ?? 0, camQuat[3] ?? 1],
            scale: [2.6, 2.6, 2.6],
          })
          .unwrap();
        boomTimer = 0.24;
        post({ channel: HUD_CHANNEL, sfx: 'boom' });
        // The loudest thing in the arena: a frag is heard across most of it.
        hearNoise(blast[0], blast[2], HEAR_BOOM_RADIUS);
        // Damage scales with the GM slider like every other pilot weapon, and
        // an active core doubles it. Falloff keeps the edge of the blast a
        // survive-and-retaliate zone instead of an instant kill.
        const base =
          FRAG_BASE_DAMAGE * (gm.playerDamage / 20) * bonuses.damage * (ultTimer > 0 ? 2 : 1);
        for (const dummy of gm.enemies ? dummies : []) {
          if (!dummy.alive) continue;
          const dx = dummy.feet[0] - blast[0];
          const dy = dummy.feet[1] + 1 - blast[1];
          const dz = dummy.feet[2] - blast[2];
          const dist = Math.hypot(dx, dy, dz);
          if (dist > FRAG_RADIUS) continue;
          const damage = Math.round(base * (1 - FRAG_FALLOFF * (dist / FRAG_RADIUS)));
          if (damage <= 0) continue;
          dummy.hp = applyDamage(dummy.hp, damage);
          lastDamage = damage;
          lastHitZone = 'body';
          damageTimer = DAMAGE_POP_TIME;
          postDamagePop([blast[0], dummy.feet[1] + 1.2, blast[2]], damage, false);
          if (dummy.hp === 0) killDummy(dummy);
          // Splash also communicates a bearing: the body was standing in the
          // blast and knows which side of it the grenade came from.
          else alertDummy(dummy, blast[0], blast[2]);
        }
        // The frag does not care who threw it: measured from the blast to the
        // camera, standing on your own grenade is a death sentence and a
        // bounce-back at arm's length still costs a chunk of health.
        if (hp > 0) {
          const sdx = (camT.pos[0] ?? 0) - blast[0];
          const sdy = (camT.pos[1] ?? 0) - blast[1];
          const sdz = (camT.pos[2] ?? 0) - blast[2];
          const selfDist = Math.hypot(sdx, sdy, sdz);
          if (selfDist <= FRAG_RADIUS) {
            const selfDamage = Math.round(
              FRAG_SELF_DAMAGE * (1 - FRAG_FALLOFF * (selfDist / FRAG_RADIUS)),
            );
            // Bearing from the pilot toward the blast, so the hurt arrow points
            // at your own grenade instead of claiming a phantom shooter.
            if (selfDamage > 0) damagePlayer(selfDamage, bearingFor(blast, camT.pos[0] ?? 0, camT.pos[2] ?? 0));
          }
        }
      }

      /** A dummy ate 100 damage: fall over, then redeploy after a delay. */
      function killDummy(dummy: Dummy): void {
        dummy.hp = 0;
        // The corpse is a body, not a target: every hit test, the AI loop and
        // the HUD readout key off this flag, so without it a dead dummy kept
        // eating shots (and paying out kills/XP for them) until it respawned.
        dummy.alive = false;
        dummy.sees = false;
        // In a run a kill is permanent: the 5 s auto-respawn is exactly what
        // would make a wave unclearable.
        dummy.respawnTimer = round.mode === 'run' ? 0 : ENEMY_RESPAWN_TIME;
        dummy.muzzleTimer = 0;
        // The engine follower walks any entity that still holds a route, and it
        // does not care that this one is lying on its face: a corpse killed
        // mid-stride kept sliding along its remaining waypoints. Drop both the
        // local route and the agent's copy the moment the body falls.
        clearDummyPath(dummy);
        dummy.goal = null;
        kills += 1;
        // Eliminations charge the core: four kills buy one activation.
        ultCharge = Math.min(1, ultCharge + 1 / ULT_KILLS_NEEDED);
        // Kills earn XP for the skill tree. The live config is updated here and
        // echoed to the HUD on the next tick, so progression survives a reload.
        playerConfig = { ...playerConfig, xp: playerConfig.xp + XP_PER_KILL };
        world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
        hideTracer(dummy);
        // Rotate around the feet, so the body drops onto the floor instead of
        // sinking through it.
        const yawQuat = quat.eulerY(dummy.yaw);
        const fall = quat.fromAxisAngle(quat.create(), [1, 0, 0], -1.45);
        const fallen = quat.create();
        quatMultiply(fallen, yawQuat, fall);
        world
          .set(dummy.root, Transform, {
            pos: [dummy.feet[0], dummy.feet[1], dummy.feet[2]],
            quat: [fallen[0] ?? 0, fallen[1] ?? 0, fallen[2] ?? 0, fallen[3] ?? 1],
          })
          .unwrap();
        // Clearing the wave is a round rule, not an AI one: check it here so
        // every kill path (bullet, grenade, splash) lands in the same place.
        if (
          round.mode === 'run' &&
          round.phase === 'wave' &&
          dummies.length > 0 &&
          dummies.every((body) => !body.alive)
        ) {
          applyRound(onWaveCleared(round));
        }
      }

    /**
     * Put exactly this round's bodies on the floor and hide the rest.
     *
     * The pool never shrinks: bodies outside the wave are scaled to zero and
     * marked dead, which is the same trick the GM "enemies off" switch uses.
     * That keeps every entity's components registered for the whole session,
     * so a wave change is a transform write instead of a spawn.
     */
    function applyRound(next: RoundState): void {
      round = next;
      const want =
        next.mode === 'sandbox'
          ? SANDBOX_ENEMY_COUNT
          : next.phase === 'wave'
            ? waveSize(next.waveIndex)
            : 0;
      // Each wave owns its own slice of the spawn table: stage 0..3 stands in
      // arena A, 4..8 in arena B, 9..14 at the finale. Taking "the first N"
      // would keep wave 1's posts alive into wave 2 and drag the fight back
      // towards the staging area instead of deeper into the range.
      const start = next.mode === 'run' && next.phase === 'wave' ? waveSpawnStart(next.waveIndex) : 0;
      const end = start + want;
      dummies = allDummies.slice(start, end);
      for (let i = 0; i < allDummies.length; i += 1) {
        const dummy = allDummies[i]!;
        if (i >= start && i < end) {
          respawnDummy(dummy);
          continue;
        }
        dummy.alive = false;
        dummy.hp = 0;
        dummy.sees = false;
        dummy.respawnTimer = 0;
        clearDummyPath(dummy);
        world.set(dummy.root, Transform, { scale: [0, 0, 0] }).unwrap();
        world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
        world.set(dummy.tracer, Transform, { scale: [0, 0, 0] }).unwrap();
      }
      if (next.mode !== 'run') {
        // Leaving a run must not leave "WAVE 2" on screen.
        post({ channel: HUD_CHANNEL, banner: 'RANGE', wave: '', roundResult: null });
        return;
      }
      if (next.phase === 'victory') post({ channel: HUD_CHANNEL, banner: 'VICTORY' });
      else if (next.phase === 'defeat') post({ channel: HUD_CHANNEL, banner: 'DEFEAT' });
      else if (next.phase === 'gap') post({ channel: HUD_CHANNEL, banner: `WAVE ${next.waveIndex + 1} CLEARED` });
      else post({ channel: HUD_CHANNEL, banner: `WAVE ${next.waveIndex + 1}` });
      // The steady readout and the result card ride on every transition, so a
      // wave change or a round ending is visible even if the next HUD tick is
      // a long way off (the realm can be paused on the same frame).
      post({
        channel: HUD_CHANNEL,
        // The result card owns the screen once a round is over; a strip behind
        // it reading "VICTORY" again is just noise.
        wave: isRoundOver(next) ? '' : waveLabel(next, aliveCount()),
        roundWave: next.waveIndex + 1,
        roundWaves: WAVE_COUNTS.length,
        roundResult: next.phase === 'victory' || next.phase === 'defeat' ? next.phase : null,
      });
    }

    /** Living bodies of the current wave. Corpses stay in the array. */
    function aliveCount(): number {
      let n = 0;
      for (const dummy of dummies) if (dummy.alive) n += 1;
      return n;
    }

    /**
     * Wipe everything a session carries: vitals, kills/XP, gun, recoil, live
     * grenades, all bodies. Shared by the pause menu's "restart" and the
     * result card's "retry" — the two differ only in what they do to the round
     * afterwards, so the state reset itself must not be duplicated.
     */
    function resetSession(): void {
      hp = Math.round(bonuses.maxHp);
      kills = 0;
      playerConfig = { ...playerConfig, xp: 0 };
      arsenal = createArsenal('car');
      showWeapon('car');
      reloadTimer = 0;
      fireTimer = 0;
      muzzleTimer = 0;
      drawTimer = 0;
      recoil = RECOIL_REST;
      recoilView = RECOIL_REST;
      recoilKick = 0;
      lastDamage = 0;
      damageTimer = 0;
      hurtTimer = 0;
      hitTick = 0;
      // Abilities go back to their authored loadout too: a fresh stim, a fresh
      // core and both frags, with any live grenade despawned.
      stimTimer = 0;
      stimCd = 0;
      ultCharge = 0;
      ultTimer = 0;
      frags = FRAG_CARRIED;
      fragRegen = 0;
      fragArmed = false;
      boomTimer = 0;
      world.set(boomNode, Transform, { scale: [0, 0, 0] }).unwrap();
      // Two grenades can be in the air, so every pooled body goes, not just one.
      for (const live of fragPool) {
        live.active = false;
        world.set(live.node, Transform, { scale: [0, 0, 0] }).unwrap();
      }
      for (const dummy of dummies) respawnDummy(dummy);
      if (!gm.enemies) setEnemiesActive(false);
      uiPaused = false;
    }

      function respawnDummy(dummy: Dummy): void {
        dummy.alive = true;
        dummy.hp = Math.round(gm.enemyHp * dummy.kit.hpScale);
        dummy.fireTimer = 0.8;
        dummy.respawnTimer = 0;
        dummy.muzzleTimer = 0;
        dummy.yaw = dummy.spawnYaw;
        // A respawn is a fresh soldier: full magazine, no memory of the pilot.
        dummy.ammo = dummy.weapon.magazine;
        dummy.reloadTimer = 0;
        dummy.burstLeft = dummy.kit.burst;
        dummy.state = 'idle';
        dummy.alertTimer = 0;
        dummy.alertTurn = 0;
        dummy.lostTimer = 0;
        dummy.searchTimer = 0;
        dummy.lastSeen = null;
        // A respawn is a fresh soldier at its post: back to the authored feet,
        // with no half-finished walk left over from the body that died.
        dummy.feet[0] = dummy.homeFeet[0];
        dummy.feet[1] = dummy.homeFeet[1];
        dummy.feet[2] = dummy.homeFeet[2];
        clearDummyPath(dummy);
        dummy.goal = null;
        dummy.repathTimer = 0;
        dummy.patrol = null;
        dummy.patrolTimer = ENEMY_PATROL_MIN;
        const yawQuat = quat.eulerY(dummy.yaw);
        world
          .set(dummy.root, Transform, {
            pos: [dummy.feet[0], dummy.feet[1], dummy.feet[2]],
            quat: [yawQuat[0] ?? 0, yawQuat[1] ?? 0, yawQuat[2] ?? 0, yawQuat[3] ?? 1],
            // Restoring the scale here is what lets the GM "enemies on" switch
            // bring bodies back: off hides them by scaling the root to zero. A
            // heavy comes back heavy, not normalised to 1.
            scale: [dummy.bodyScale, dummy.bodyScale, dummy.bodyScale],
          })
          .unwrap();
        world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
        hideTracer(dummy);
      }

      /**
       * Incoming round. The damage is already settled (hitscan, same as the
       * pilot's guns); this only draws the bullet: a short streak that leaves
       * the muzzle and flies at the shooter's bullet speed to the impact point.
       * It used to be one box stretched from muzzle to impact — a bar hanging
       * in the air — which is what gave the incoming fire away as fake.
       */
      function showTracer(
        dummy: Dummy,
        from: readonly [number, number, number],
        aim: readonly [number, number, number],
      ): void {
        const dx = aim[0] - from[0];
        const dy = aim[1] - from[1];
        const dz = aim[2] - from[2];
        const dist = Math.max(0.6, Math.hypot(dx, dy, dz));
        const inv = 1 / dist;
        dummy.tracerFrom = [from[0], from[1], from[2]];
        dummy.tracerDir = [dx * inv, dy * inv, dz * inv];
        dummy.tracerDist = dist;
        // Start one streak-length in, so the round leaves the barrel visible
        // instead of popping into existence a frame later.
        dummy.tracerTravel = Math.min(ENEMY_TRACER_STREAK, dist);
        dummy.tracerSpeed = Math.max(1, dummy.weapon.bulletSpeed);
        // Flight time plus the time for the tail to clear the impact point.
        dummy.tracerTimer = dist / dummy.tracerSpeed + ENEMY_TRACER_STREAK / dummy.tracerSpeed + 0.08;
        stepIncomingTracer(dummy, 0);
      }

      /** Advance one incoming round and stretch its box between head and tail. */
      function stepIncomingTracer(dummy: Dummy, dt: number): void {
        dummy.tracerTravel += dummy.tracerSpeed * dt;
        const span = tracerSpan(dummy.tracerTravel, dummy.tracerDist, ENEMY_TRACER_STREAK);
        if (span.done) {
          hideTracer(dummy);
          return;
        }
        const camT = world.get(camera, Transform).unwrap();
        const fx = dummy.tracerFrom[0];
        const fy = dummy.tracerFrom[1];
        const fz = dummy.tracerFrom[2];
        const dx = dummy.tracerDir[0];
        const dy = dummy.tracerDir[1];
        const dz = dummy.tracerDir[2];
        const tipX = fx + dx * span.head;
        const tipY = fy + dy * span.head;
        const tipZ = fz + dz * span.head;
        const tailX = fx + dx * span.tail;
        const tailY = fy + dy * span.tail;
        const tailZ = fz + dz * span.tail;
        // A round that passes within arm's length of the eye is a full-screen
        // pale sheet, not a bullet: the box is 2 m long, so up close it covers
        // the whole view. Cull the streak while it is that near — the hit
        // vignette and the impact spark still tell the player what happened.
        const near = pointSegmentDistance(
          camT.pos[0] ?? 0,
          camT.pos[1] ?? 0,
          camT.pos[2] ?? 0,
          tailX,
          tailY,
          tailZ,
          tipX,
          tipY,
          tipZ,
        );
        if (near < ENEMY_TRACER_NEAR_CULL) {
          world.set(dummy.tracer, Transform, { scale: [0, 0, 0] }).unwrap();
          return;
        }
        // fromLookAt points the box's long axis (-Z) at the tip.
        const rotation = quat.fromLookAt(quat.create(), [tailX, tailY, tailZ], [tipX, tipY, tipZ], [0, 1, 0]);
        world
          .set(dummy.tracer, Transform, {
            pos: [(tipX + tailX) / 2, (tipY + tailY) / 2, (tipZ + tailZ) / 2],
            quat: [rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0, rotation[3] ?? 1],
            scale: [ENEMY_TRACER_WIDTH, ENEMY_TRACER_WIDTH, Math.max(0.05, span.head - span.tail)],
          })
          .unwrap();
      }

      function hideTracer(dummy: Dummy): void {
        dummy.tracerTimer = 0;
        dummy.tracerTravel = 0;
        world.set(dummy.tracer, Transform, { scale: [0, 0, 0] }).unwrap();
      }

      // ---- outgoing rounds: pilot tracers -----------------------------------
      // The hit verdict is hitscan (delivered on the trigger frame); these
      // helpers only draw the flight. Same split Titanfall 2 makes: instant
      // damage, visible bullet.

      /**
       * World-space muzzle of the drawn weapon. The scene nests muzzle under
       * gun under camera, and the ECS Transform stores the parent-local part,
       * so the world point is composed here: gun-local muzzle → camera-local
       * (rotate by the gun's cant, add the gun's sway pose) → world (rotate by
       * the camera, add the eye).
       */
      function muzzleWorld(): [number, number, number] {
        const camT = world.get(camera, Transform).unwrap();
        const gunT = world.get(gun, Transform).unwrap();
        const mzT = world.get(arsenal.active === 'wingman' ? muzzleWingman : muzzle, Transform).unwrap();
        const gunQuat: [number, number, number, number] = [
          gunT.quat[0] ?? 0,
          gunT.quat[1] ?? 0,
          gunT.quat[2] ?? 0,
          gunT.quat[3] ?? 1,
        ];
        const inGun = quat.transformVec3(
          vec3.create(),
          gunQuat,
          [mzT.pos[0] ?? 0, mzT.pos[1] ?? 0, mzT.pos[2] ?? 0],
        );
        const camLocal = [
          (gunT.pos[0] ?? 0) + inGun[0],
          (gunT.pos[1] ?? 0) + inGun[1],
          (gunT.pos[2] ?? 0) + inGun[2],
        ];
        const camQuat: [number, number, number, number] = [
          camT.quat[0] ?? 0,
          camT.quat[1] ?? 0,
          camT.quat[2] ?? 0,
          camT.quat[3] ?? 1,
        ];
        const offset = quat.transformVec3(vec3.create(), camQuat, camLocal);
        return [
          (camT.pos[0] ?? 0) + offset[0],
          (camT.pos[1] ?? 0) + offset[1],
          (camT.pos[2] ?? 0) + offset[2],
        ];
      }

      /** The impact spark: the same billboard the old instant path wrote. */
      function spawnImpact(p: PendingImpact): void {
        world
          .set(impact, Transform, {
            pos: [p.point[0] + p.nx * 0.01, p.point[1] + p.ny * 0.01, p.point[2] + p.nz * 0.01],
            quat: [p.quat[0] ?? 0, p.quat[1] ?? 0, p.quat[2] ?? 0, p.quat[3] ?? 1],
            scale: [p.size, p.size, p.size],
          })
          .unwrap();
        impactTimer = IMPACT_TIME;
      }

      /**
       * Claim the next round-robin slot and start a streak flying at `speed`
       * m/s. If the slot is still flying (a burst outran the pool — the CAR
       * can do it past ~55 m), its pending spark lands where it is instead of
       * being dropped silently.
       */
      function launchTracer(
        from: readonly [number, number, number],
        dir: readonly [number, number, number],
        dist: number,
        speed: number,
        pending: PendingImpact,
      ): void {
        const slot = tracerPool[tracerCursor];
        tracerCursor = (tracerCursor + 1) % tracerPool.length;
        if (slot.active && slot.pending !== null) spawnImpact(slot.pending);
        slot.active = true;
        slot.from = [from[0], from[1], from[2]];
        slot.dir = [dir[0], dir[1], dir[2]];
        slot.dist = Math.max(0.5, dist);
        slot.travelled = 0;
        slot.speed = Math.max(1, speed);
        slot.pending = pending;
      }

      /**
       * Advance every live streak. A streak is the last TRACER_STREAK metres
       * of the trajectory: head flies at bullet speed, tail follows, the box
       * is stretched between them. On arrival the held spark appears.
       */
      function stepTracers(dt: number): void {
        for (const slot of tracerPool) {
          if (!slot.active) continue;
          slot.travelled += slot.speed * dt;
          // Both ends advance past the impact point — see gameplay/tracer.ts:
          // clamping the tail to the head is what used to pin the streak to
          // the wall forever.
          const span = tracerSpan(slot.travelled, slot.dist, TRACER_STREAK);
          if (slot.pending !== null && span.arrived) {
            spawnImpact(slot.pending);
            slot.pending = null;
          }
          if (span.done) {
            slot.active = false;
            world.set(slot.handle, Transform, { scale: [0, 0, 0] }).unwrap();
            continue;
          }
          const head = span.head;
          const tail = span.tail;
          const tipX = slot.from[0] + slot.dir[0] * head;
          const tipY = slot.from[1] + slot.dir[1] * head;
          const tipZ = slot.from[2] + slot.dir[2] * head;
          const tailX = slot.from[0] + slot.dir[0] * tail;
          const tailY = slot.from[1] + slot.dir[1] * tail;
          const tailZ = slot.from[2] + slot.dir[2] * tail;
          // fromLookAt points the box's long axis (-Z) at the tip, exactly the
          // way the incoming-round tracer is oriented.
          const rotation = quat.fromLookAt(quat.create(), [tailX, tailY, tailZ], [tipX, tipY, tipZ], [0, 1, 0]);
          world
            .set(slot.handle, Transform, {
              pos: [(tipX + tailX) / 2, (tipY + tailY) / 2, (tipZ + tailZ) / 2],
              quat: [rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0, rotation[3] ?? 1],
              scale: [TRACER_WIDTH, TRACER_WIDTH, Math.max(0.05, head - tail)],
            })
            .unwrap();
        }
      }

      /** Death, fall or restart: no streak may outlive the pilot's round. */
      function clearTracers(): void {
        for (const slot of tracerPool) {
          slot.active = false;
          slot.pending = null;
          world.set(slot.handle, Transform, { scale: [0, 0, 0] }).unwrap();
        }
      }

      /**
       * Bearing of a sound/shooter in screen space: 0 = dead ahead, +90 =
       * right, ±180 = behind. Drives both the stereo pan and the on-screen
       * damage arrow, so a hit through a gap in cover is explainable.
       */
      function bearingFor(
        feet: readonly [number, number, number],
        camX: number,
        camZ: number,
      ): number {
        const dx = feet[0] - camX;
        const dz = feet[2] - camZ;
        const len = Math.hypot(dx, dz);
        if (len < 1e-4) return 0;
        const sin = Math.sin(yaw);
        const cos = Math.cos(yaw);
        const ahead = (dx / len) * -sin + (dz / len) * -cos;
        const rightAmount = (dx / len) * cos + (dz / len) * -sin;
        return (Math.atan2(rightAmount, ahead) * 180) / Math.PI;
      }

      /** Horizontal stereo position of a sound source: -1 hard left, +1 right. */
      function panFor(
        feet: readonly [number, number, number],
        camX: number,
        camZ: number,
      ): number {
        const bearing = (bearingFor(feet, camX, camZ) * Math.PI) / 180;
        return Math.max(-1, Math.min(1, Math.sin(bearing)));
      }

      function damagePlayer(amount: number, bearing = 0): void {
        if (hp <= 0) return;
        hp = applyDamage(hp, amount);
        hurtTimer = HURT_TIME;
        lastHurtDir = bearing;
        if (hp > 0) return;
        // A run ends here; the sandbox keeps its instant redeploy.
        if (round.mode === 'run') {
          applyRound(onPlayerDown(round));
          return;
        }
        redeploy('KIA — REDEPLOYED');
      }

      /**
       * The pilot's motion as the dummies see it. Wall run wins over slide and
       * air wins over nothing: a wall run is also airborne, so the flags must
       * be tested in that order.
       */
      function pilotMobility(): PilotMobility {
        return {
          speed: horizontalSpeed(move),
          wallRun: move.wallRun,
          sliding: move.sliding,
          airborne: !grounded && !move.wallRun && !move.sliding,
        };
      }

      /** Full reset: out of bounds, or shot down. Also refills health. */
      function redeploy(banner: string): void {
        // No outgoing streak may outlive the round that fired it: death, a
        // fall and a full restart all come through here.
        clearTracers();
        const physics = world.hasResource('PhysicsWorld')
          ? world.getResource<PhysicsWorld>('PhysicsWorld')
          : null;
        physics?.teleport(
          player,
          vec3.create(PLAYER_SPAWN.x, PLAYER_SPAWN.y, PLAYER_SPAWN.z),
        );
        move = IDLE_STATE;
        // Keep the pilot's heading across a redeploy: the position jump already
        // tells the story, and silently rotating the camera on top of it feels
        // like the game grabbed the mouse. Only the pitch is levelled, and it
        // eases back over a third of a second.
        pitchRecenter = 0.35;
        roll = 0;
        eyeOffset = EYE_OFFSET_STAND;
        grounded = false;
        prevGrounded = false;
        controllerWasGrounded = false;
        prevJumps = 0;
        jumpQueued = false;
        crouchQueued = false;
        hp = PLAYER_MAX_HP;
        hurtTimer = 0;
        graceTimer = PLAYER_GRACE;
        post({ channel: HUD_CHANNEL, banner, sfx: 'land' });
      }

      // ------------------------------------------------------------------- GM
      /**
       * Apply a game-master intent. The rules (ranges, steps, what "reset"
       * means) live in `gm.ts`; this only carries them into the live objects so
       * a change is visible on the very next frame.
       */
      function applyGm(patch: Partial<GmState>): void {
        const before = gm;
        gm = clampGm(patch, gm);

        if (gm.enemyHp !== before.enemyHp) {
          // A new health pool is easiest to read from full: alive dummies are
          // topped up, dead ones get the new pool when they respawn.
          for (const dummy of dummies) {
            if (dummy.alive) dummy.hp = Math.round(gm.enemyHp * dummy.kit.hpScale);
          }
        }
        if (gm.enemies !== before.enemies) setEnemiesActive(gm.enemies);
        if (gm.enemyAi !== before.enemyAi) setEnemyAiActive(gm.enemyAi);
      }

      /**
       * Wake the dummies up or put them back to sleep, without touching whether
       * they exist: "AI off" has to leave static targets behind, not an empty
       * range. Going quiet also clears a muzzle flash and tracer that were
       * already in flight, since the system that ages them stops running; going
       * live pays back the fire delay so the first burst is not a jump scare.
       */
      function setEnemyAiActive(active: boolean): void {
        for (const dummy of dummies) {
          if (active) {
            dummy.fireTimer = 0.9;
            // Wake up, do not snap. Nobody picks a patrol bearing on the frame
            // the switch flips: the squad stands for a beat and then starts to
            // move, so switching AI on behind a grunt does not look like it
            // spotted the pilot through the back of its head.
            dummy.state = 'idle';
            dummy.lastSeen = null;
            dummy.sees = false;
            dummy.alertTurn = 0;
            dummy.lostTimer = 0;
            dummy.patrol = null;
            dummy.patrolTimer = ENEMY_WAKE_TIME + Math.random() * 0.8;
            clearDummyPath(dummy);
            dummy.goal = null;
            dummy.repathTimer = 0;
            continue;
          }
          dummy.fireTimer = 0;
          dummy.muzzleTimer = 0;
          dummy.tracerTimer = 0;
          world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
          hideTracer(dummy);
        }
      }

      /**
       * Show or hide the whole dummy cast. Off scales each root to zero (every
       * part is a child, so one write hides body, head, muzzle and tracer) and
       * lets the AI system skip them; on restores them at full health, because
       * "enemies on" after a paused range should hand the pilot live targets
       * again rather than a pile of corpses.
       */
      function setEnemiesActive(active: boolean): void {
        for (const dummy of dummies) {
          if (active) {
            respawnDummy(dummy);
            continue;
          }
          dummy.muzzleTimer = 0;
          dummy.tracerTimer = 0;
          world.set(dummy.root, Transform, { scale: [0, 0, 0] }).unwrap();
          world.set(dummy.muzzle, Transform, { scale: [0, 0, 0] }).unwrap();
          world.set(dummy.tracer, Transform, { scale: [0, 0, 0] }).unwrap();
        }
      }

      /** GM panel commands arrive on the same paired port the HUD stream uses. */
      function onGmMessage(event: MessageEvent): void {
        const data = event.data as
          | {
              channel?: string;
              enemies?: boolean;
              enemyAi?: boolean;
              /**
               * Whether the GM panel is showing. The panel owns the number row
               * while it is up (1 = enemies, 2 = respawn), so the slot keys must
               * stop swapping weapons for as long as it is open.
               */
              panelOpen?: boolean;
              step?: string;
              direction?: number;
              action?: string;
            }
          | null;
        if (!data || data.channel !== GM_CHANNEL) return;
        if (typeof data.panelOpen === 'boolean') gmPanelOpen = data.panelOpen;
        if (data.action === 'reset') {
          applyGm(GM_DEFAULTS);
          return;
        }
        if (data.action === 'restart') {
          // Full restart from the pause menu: put the pilot back at spawn with
          // a clean slate and restore the range. GM values, perks and settings
          // are left alone — those are deliberate player choices, not session
          // state. Progression (kills / XP) and the gun are session state, so
          // they go back to zero.
          applyGm(GM_DEFAULTS);
          resetSession();
          redeploy('RESTARTED');
          return;
        }
        if (data.action === 'retry') {
          // Retry after a result card: same clean slate, but the round goes
          // back to wave 1 instead of back to the range. GM values stay put —
          // retrying must not secretly un-nerf the enemies you just lost to.
          resetSession();
          redeploy('WAVE 1');
          applyRound(startRound());
          // Same rule as F2: a retried round is still a fight. Set after the
          // round so the wake-up lands on the bodies wave 1 actually owns.
          if (!gm.enemyAi) applyGm({ enemyAi: true });
          return;
        }
        if (data.action === 'respawn') {
          redeploy('RESPAWNED');
          return;
        }
        if (data.action === 'revive') {
          for (const dummy of dummies) respawnDummy(dummy);
          if (!gm.enemies) setEnemiesActive(false);
          return;
        }
        // Dev-only shortcuts, next to respawn/revive: the wave and round paths
        // are rules, not reflexes, so the headless probe drives them directly
        // instead of trying to aim at four moving bodies for forty seconds.
        if (data.action === 'wave-clear') {
          for (const dummy of dummies) if (dummy.alive) killDummy(dummy);
          return;
        }
        if (data.action === 'player-kill') {
          damagePlayer(1000);
          return;
        }
        if (data.step === 'playerDamage' || data.step === 'enemyDamage' || data.step === 'enemyHp') {
          const direction = typeof data.direction === 'number' && data.direction < 0 ? -1 : 1;
          applyGm(stepGm(data.step, gm, direction));
          return;
        }
        if (typeof data.enemies === 'boolean') applyGm({ enemies: data.enemies });
        if (typeof data.enemyAi === 'boolean') applyGm({ enemyAi: data.enemyAi });
      }

      /**
       * Settings / perks / pause arrive from the Options, Skills and pause
       * menus. Config is sanitised by the pure module before it is applied, so
       * a stale widget cannot write an illegal sensitivity or overspend points.
       * XP is owned here (earned by kills), so the HUD cannot grant itself levels.
       */
      function onPlayerMessage(event: MessageEvent): void {
        const data = event.data as
          | { channel?: string; config?: unknown; paused?: boolean }
          | null;
        if (!data || data.channel !== PLAYER_CHANNEL) return;
        if (data.config !== undefined) {
          // Keep the realm's XP: the widget only edits settings and perk ranks.
          const incoming = sanitiseConfig(data.config);
          playerConfig = { ...incoming, xp: playerConfig.xp };
          bonuses = bonusesOf(playerConfig);
          // Ironhide raising max HP tops the pilot up by the new headroom so a
          // perk never feels like it cost you health the moment you buy it.
          if (bonuses.maxHp > PLAYER_MAX_HP) {
            hp = Math.min(bonuses.maxHp, hp + (bonuses.maxHp - PLAYER_MAX_HP));
          }
        }
        if (typeof data.paused === 'boolean') uiPaused = data.paused;
      }

      const port = host.port;
      port?.addEventListener('message', onGmMessage);
      port?.addEventListener('message', onPlayerMessage);
      port?.start?.();
      yield () => {
        port?.removeEventListener('message', onGmMessage);
        port?.removeEventListener('message', onPlayerMessage);
      };
    }, 'pilot-range/gameplay');
  },
};

/** Local quaternion multiply kept here so the plugin does not allocate helpers per frame. */
function quatMultiply(out: Quat, a: ArrayLike<number>, b: ArrayLike<number>): void {
  const ax = a[0] ?? 0;
  const ay = a[1] ?? 0;
  const az = a[2] ?? 0;
  const aw = a[3] ?? 1;
  const bx = b[0] ?? 0;
  const by = b[1] ?? 0;
  const bz = b[2] ?? 0;
  const bw = b[3] ?? 1;
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
}
