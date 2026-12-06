import { quat } from '@forgeax/engine/math';
import { definePack } from '@forgeax/engine/pack/source';
import {
  CharacterController,
  Collider,
  ColliderShapeValue,
  RigidBody,
  RigidBodyTypeValue,
} from '@forgeax/engine/physics';
import {
  ANTIALIAS_MSAA,
  BLOOM_ENABLED,
  Camera,
  DirectionalLight,
  MeshFilter,
  MeshRenderer,
  perspective,
  SKYBOX_MODE_CUBEMAP,
  SkyboxBackground,
  Skylight,
  TONEMAP_ACES_FILMIC,
} from '@forgeax/engine/render';
import { ChildOf, Mobility, MobilityKindValue, Name, Transform } from '@forgeax/engine/scene';
import type { SceneAsset, SceneEntity } from '@forgeax/engine/types';
import { ok } from '@forgeax/engine/types';
import { assetGuid, guidText, PACKAGE_IDS, SUN_OUTGOING_DIRECTION } from './shared/asset-refs.ts';
import { EYE_HEIGHT, CURVED_WALLS, CURVE_CHORD, LEVEL_BOXES, PLAYER_SPAWN, WALL_STRIPES, type CurvedWall, type LevelBox } from './gameplay/level.ts';
import { CAR_SMG_BOUNDS } from './gun/car-smg.mesh.ts';
import { WINGMAN_BOUNDS } from './gun/wingman.mesh.ts';
import { WEAPONS } from './gameplay/weapons.ts';
import { ENEMY_SPAWNS, type EnemyArchetype, type EnemySpawn } from './gameplay/combat.ts';

const levelMeshHandle = (key: string) =>
  guidText(assetGuid(PACKAGE_IDS.geometry, `mesh/level/${key}`));

const edgeMeshHandle = guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/edge'));

/**
 * Edge wireframe thickness in metres (ProBuilder-style block outlines).
 *
 * 4 cm was not a style choice, it was a bug: at 12 m that bar covers about one
 * pixel, so as the camera drifted it flipped between "bar" and "wall" from frame
 * to frame — the shimmering white seams along every block junction. Multi-sample
 * AA cannot fix it (4 samples still leaves a sub-pixel bar alternating). A
 * 10 cm frame stays 3–4 px wide at playable range and reads as trim instead of
 * noise.
 */
const EDGE_T = 0.04;

const STATIC_RIGID = { RigidBody: { type: RigidBodyTypeValue.static } } as const;

const STATIC = { Mobility: { kind: MobilityKindValue.static } } as const;

function levelEntity(entry: LevelBox): readonly [string, SceneEntity] {
  return [
    entry.key,
    {
      components: {
        Name: { value: entry.name },
        Transform: {
          pos: entry.center,
          // The per-box mesh is authored at true size; no entity scaling.
          scale: [1, 1, 1],
          ...(entry.rotation ? { quat: entry.rotation } : {}),
        },
        MeshFilter: { assetHandle: levelMeshHandle(entry.key) },
        MeshRenderer: { materials: [] },
        ...STATIC_RIGID,
        // The collider must carry the true half extents itself: entity scale
        // is 1 now, so the old "0.5 cube scaled by the transform" trick would
        // leave every block with a 1 m collider and drop the pilot through.
        Collider: {
          shape: ColliderShapeValue.cuboid,
          halfExtents: [entry.half[0], entry.half[1], entry.half[2]],
          friction: 0.9,
          restitution: 0,
        },
        ...STATIC,
      },
    },
  ];
}

/**
 * ProBuilder edge wireframe: 12 thin frame boxes tracing each block's edges,
 * parented to the block so rotated blocks (the crate) inherit the rotation.
 * Blocks are scale-1 entities whose mesh is authored at true size, so the
 * frames are placed in metric offsets from the block centre. (The original
 * normalized-fraction offsets assumed the parent transform carried the box
 * size; after the per-box-mesh change they rendered as floating 1 m
 * wireframe cubes near each block's centre.)
 */
function edgeFrameEntities(entry: LevelBox): readonly (readonly [string, SceneEntity])[] {
  const W = entry.half[0] * 2;
  const H = entry.half[1] * 2;
  const D = entry.half[2] * 2;
  const t = EDGE_T;
  // Centre offset that leaves the frame protruding just beyond the face.
  const ox = entry.half[0] + t / 2;
  const oy = entry.half[1] + t / 2;
  const oz = entry.half[2] + t / 2;

  type Spec = {
    readonly axis: 'x' | 'y' | 'z';
    readonly pos: readonly [number, number, number];
    readonly scale: readonly [number, number, number];
  };
  const signs = [1, -1] as const;
  const specs: Spec[] = [];
  for (const y of signs) {
    for (const z of signs) {
      specs.push({ axis: 'x', pos: [0, y * oy, z * oz], scale: [W, t, t] });
    }
  }
  for (const x of signs) {
    for (const z of signs) {
      specs.push({ axis: 'y', pos: [x * ox, 0, z * oz], scale: [t, H, t] });
    }
  }
  for (const x of signs) {
    for (const y of signs) {
      specs.push({ axis: 'z', pos: [x * ox, y * oy, 0], scale: [t, t, D] });
    }
  }

  return specs.map((spec, i): readonly [string, SceneEntity] => {
    const key = `edge-${entry.key}-${spec.axis}-${i}`;
    return [
      key,
      {
        components: {
          Name: { value: `${entry.name} Edge ${i}` },
          Transform: { pos: spec.pos, scale: spec.scale },
          ChildOf: { parent: entry.key },
          MeshFilter: { assetHandle: edgeMeshHandle },
          MeshRenderer: { materials: [] },
        },
      },
    ];
  });
}

/** Decorative mesh-only prop (no collider). */
function deco(
  key: string,
  name: string,
  material: LevelBox['material'],
  pos: readonly [number, number, number],
  scale: readonly [number, number, number],
  parent?: string,
  rotation?: readonly [number, number, number, number],
): readonly [string, SceneEntity] {
  return [
    key,
    {
      components: {
        Name: { value: name },
        Transform: { pos, scale, ...(rotation ? { quat: rotation } : {}) },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, `mesh/${material}`)) },
        MeshRenderer: { materials: [] },
        ...(parent ? { ChildOf: { parent } } : {}),
      },
    },
  ];
}

/**
 * Curved wall: one true-arc visual mesh (authored around the cylinder centre,
 * so the entity sits at [cx, 0, cz]) plus a ring of thin rotated cuboid
 * colliders tracking the arc. The KCC is tuned against convex primitives, so
 * segment cuboids are the safe collider choice, and gameplay reads the exact
 * radial normal from the analytic probe anyway.
 *
 * The ring is tessellated with the same CURVE_CHORD the mesh uses (see
 * level.ts for why 0.4 m and not 0.8 m — a coarser ring makes the concave face
 * loss-and-regain contact once per segment, which reads as judder).
 */
function curvedWallEntities(wall: CurvedWall): readonly (readonly [string, SceneEntity])[] {
  const out: (readonly [string, SceneEntity])[] = [
    [
      wall.key,
      {
        components: {
          Name: { value: wall.name },
          Transform: { pos: [wall.center[0], 0, wall.center[1]], scale: [1, 1, 1] },
          MeshFilter: { assetHandle: levelMeshHandle(wall.key) },
          MeshRenderer: { materials: [] },
          ...STATIC,
        },
      },
    ],
  ];

  const midR = (wall.innerR + wall.outerR) / 2;
  const span = wall.a1 - wall.a0;
  const segments = Math.max(8, Math.ceil((span * midR) / CURVE_CHORD));
  const chord = 2 * midR * Math.sin(span / segments / 2) + 0.02;
  const yawQuat = (t: number) => {
    const q = quat.eulerY(-t);
    return [q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1] as const;
  };
  for (let i = 0; i < segments; i += 1) {
    const t = wall.a0 + ((i + 0.5) * span) / segments;
    out.push([
      `${wall.key}-collider-${i}`,
      {
        components: {
          Name: { value: `${wall.name} Collider ${i}` },
          Transform: {
            pos: [
              wall.center[0] + midR * Math.cos(t),
              (wall.y0 + wall.y1) / 2,
              wall.center[1] + midR * Math.sin(t),
            ],
            quat: yawQuat(t),
          },
          ...STATIC_RIGID,
          Collider: {
            shape: ColliderShapeValue.cuboid,
            halfExtents: [
              (wall.outerR - wall.innerR) / 2,
              (wall.y1 - wall.y0) / 2,
              chord / 2,
            ],
            friction: 0.9,
            restitution: 0,
          },
          ...STATIC,
        },
      },
    ]);
  }
  return out;
}

const ZERO = [0, 0, 0] as const;

/**
 * A target dummy: one root at the feet plus block parts. The hit volumes in
 * `gameplay/combat.ts` tile the torso/legs and the head exactly the way these
 * parts are drawn, so what you see is what you shoot.
 *
 * Dummies carry no collider on purpose: they are range targets, not obstacles,
 * and a dead dummy must never keep blocking the lane.
 */
/**
 * Per-archetype look. Everything here is inside the hit volumes in
 * `gameplay/combat.ts` once the root scale is applied, so a pilot can never see
 * armour that eats no bullets: the silhouette thickens, it does not grow extra
 * limbs outside the box.
 *
 *   assault  — the baseline: orange suit, medium build
 *   marksman — narrow blue-grey frame, small head, long barrel + optic
 *   heavy    — 1.1x body, wide torso, thick legs, oversized head, gunmetal + red
 */
interface DummyLook {
  readonly body: LevelBox['material'];
  readonly head: LevelBox['material'];
  readonly visor: LevelBox['material'];
  /** Root scale. Gameplay mirrors this in `ENEMY_KITS.bodyScale` for hit tests. */
  readonly scale: number;
  readonly torso: readonly [number, number, number];
  readonly leg: readonly [number, number, number];
  readonly arm: readonly [number, number, number];
  readonly headSize: readonly [number, number, number];
  readonly gun: readonly [number, number, number];
}

const DUMMY_LOOKS: Readonly<Record<EnemyArchetype, DummyLook>> = Object.freeze({
  assault: {
    body: 'enemy-body',
    head: 'enemy-head',
    visor: 'enemy-visor',
    scale: 1,
    torso: [0.62, 0.58, 0.34],
    leg: [0.18, 0.7, 0.22],
    arm: [0.16, 0.52, 0.2],
    headSize: [0.3, 0.32, 0.3],
    gun: [0.09, 0.1, 0.42],
  },
  marksman: {
    body: 'enemy-body-marksman',
    head: 'enemy-head-marksman',
    visor: 'enemy-visor-marksman',
    scale: 1,
    torso: [0.5, 0.6, 0.3],
    leg: [0.15, 0.72, 0.2],
    arm: [0.14, 0.54, 0.18],
    headSize: [0.26, 0.29, 0.27],
    gun: [0.07, 0.08, 0.62],
  },
  heavy: {
    body: 'enemy-body-heavy',
    head: 'enemy-head-heavy',
    visor: 'enemy-visor-heavy',
    scale: 1.1,
    torso: [0.66, 0.6, 0.4],
    leg: [0.24, 0.66, 0.28],
    arm: [0.21, 0.5, 0.26],
    headSize: [0.32, 0.31, 0.33],
    gun: [0.11, 0.12, 0.46],
  },
});

function enemyEntities(spawn: EnemySpawn): readonly (readonly [string, SceneEntity])[] {
  const root = `${spawn.key}-root`;
  const yawQuat = quat.eulerY(spawn.yaw);
  const look = DUMMY_LOOKS[spawn.archetype];
  const out: (readonly [string, SceneEntity])[] = [
    [
      root,
      {
        components: {
          Name: { value: spawn.name },
          Transform: {
            pos: spawn.feet,
            quat: [yawQuat[0] ?? 0, yawQuat[1] ?? 0, yawQuat[2] ?? 0, yawQuat[3] ?? 1],
            // The whole build scales together, so proportions stay consistent
            // and the muzzle offset gameplay computes scales with it.
            scale: [look.scale, look.scale, look.scale],
          },
        },
      },
    ],
  ];

  const parts: {
    readonly suffix: string;
    readonly name: string;
    readonly material: LevelBox['material'];
    readonly pos: readonly [number, number, number];
    readonly scale: readonly [number, number, number];
  }[] = [
    { suffix: 'leg-l', name: 'Leg L', material: look.body, pos: [-0.14, 0.35, 0], scale: look.leg },
    { suffix: 'leg-r', name: 'Leg R', material: look.body, pos: [0.14, 0.35, 0], scale: look.leg },
    { suffix: 'torso', name: 'Torso', material: look.body, pos: [0, 0.99, 0], scale: look.torso },
    { suffix: 'arm-l', name: 'Arm L', material: look.body, pos: [-0.39, 1.0, 0], scale: look.arm },
    { suffix: 'arm-r', name: 'Arm R', material: look.body, pos: [0.39, 1.0, 0], scale: look.arm },
    { suffix: 'head', name: 'Head', material: look.head, pos: [0, 1.44, 0], scale: look.headSize },
    {
      suffix: 'visor',
      name: 'Visor',
      material: look.visor,
      pos: [0, 1.46, -0.155],
      scale: spawn.archetype === 'heavy' ? [0.26, 0.07, 0.02] : [0.22, 0.06, 0.02],
    },
    { suffix: 'gun', name: 'Dummy Rifle', material: 'enemy-gun', pos: [0.3, 1.02, -0.24], scale: look.gun },
  ];

  // Kit tells that sit outside the hit box on purpose: a barrel and an optic are
  // props, not armour, so nothing here promises a hit that does not register.
  if (spawn.archetype === 'marksman') {
    parts.push({
      suffix: 'barrel',
      name: 'Long Barrel',
      material: 'enemy-gun',
      pos: [0.3, 1.02, -0.62],
      scale: [0.045, 0.045, 0.3],
    });
    parts.push({
      suffix: 'optic',
      name: 'Optic',
      material: look.visor,
      pos: [0, 1.62, -0.04],
      scale: [0.1, 0.05, 0.12],
    });
  }
  if (spawn.archetype === 'heavy') {
    // A blunt helmet crest: the silhouette reads "heavy" even in a dark corner.
    parts.push({
      suffix: 'crest',
      name: 'Helmet Crest',
      material: look.visor,
      pos: [0, 1.6, 0.02],
      scale: [0.1, 0.05, 0.26],
    });
  }

  for (const part of parts) {
    const key = `${spawn.key}-${part.suffix}`;
    out.push([
      key,
      {
        components: {
          Name: { value: `${spawn.name} ${part.name}` },
          Transform: { pos: part.pos, scale: part.scale },
          ChildOf: { parent: root },
          MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, `mesh/${part.material}`)) },
          MeshRenderer: { materials: [] },
        },
      },
    ]);
  }

  // Muzzle flash sits at the barrel tip and is scaled to zero until it fires.
  const muzzleKey = `${spawn.key}-muzzle`;
  out.push([
    muzzleKey,
    {
      components: {
        Name: { value: `${spawn.name} Muzzle` },
        Transform: { pos: [0.3, 1.02, -0.48], scale: [0, 0, 0] },
        ChildOf: { parent: root },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/muzzle')) },
        MeshRenderer: { materials: [] },
      },
    },
  ]);

  // Incoming-round tracer. Deliberately NOT a child of the rotating root:
  // gameplay writes it in world space (muzzle → impact), and a parent rotation
  // would fight that every frame.
  const tracerKey = `${spawn.key}-tracer`;
  out.push([
    tracerKey,
    {
      components: {
        Name: { value: `${spawn.name} Tracer` },
        Transform: { pos: [0, 0, 0], scale: [0, 0, 0] },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/tracer')) },
        MeshRenderer: { materials: [] },
      },
    },
  ]);

  return out;
}

export default definePack({
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.scene,
  name: 'Pilot Range / Scene',
  sceneComponents: [
    Camera,
    CharacterController,
    ChildOf,
    Collider,
    DirectionalLight,
    MeshFilter,
    MeshRenderer,
    Mobility,
    Name,
    RigidBody,
    SkyboxBackground,
    Skylight,
    Transform,
  ],
  build: () => {
    const entities: Record<string, SceneEntity> = {};
    for (const entry of LEVEL_BOXES) {
      const [key, entity] = levelEntity(entry);
      entities[key] = entity;
      for (const [edgeKey, edgeEntity] of edgeFrameEntities(entry)) {
        entities[edgeKey] = edgeEntity;
      }
    }

    for (const wall of CURVED_WALLS) {
      for (const [key, entity] of curvedWallEntities(wall)) {
        entities[key] = entity;
      }
    }

    // Wall-run stripes are derived from the level so they cannot drift.
    for (const stripe of WALL_STRIPES) {
      const wall = LEVEL_BOXES.find((entry) => entry.key === stripe.key);
      if (wall === undefined) continue;
      const key = `stripe-${stripe.key}`;
      const alongX = stripe.axis === 'z';
      const offset = stripe.face * ((alongX ? wall.half[2] : wall.half[0]) + 0.05);
      entities[key] = deco(
        key,
        `${wall.name} Stripe`,
        'stripe',
        alongX
          ? [wall.center[0], stripe.y, wall.center[2] + offset]
          : [wall.center[0] + offset, stripe.y, wall.center[2]],
        alongX ? [stripe.length, 0.12, 0.05] : [0.05, 0.12, stripe.length],
      )[1];
    }

    for (const spawn of ENEMY_SPAWNS) {
      for (const [key, entity] of enemyEntities(spawn)) {
        entities[key] = entity;
      }
    }

    entities.sun = {
      components: {
        Name: { value: 'Range Sun' },
        DirectionalLight: {
          direction: SUN_OUTGOING_DIRECTION,
          color: [1, 0.97, 0.92],
          intensity: 3.0,
          castShadow: true,
          cascadeCount: 3,
          splitLambda: 0.72,
          cascadeBlend: 0.08,
          mapSize: 2048,
          depthBias: 0.005,
          // 0.06 left thin acne along wall/floor junctions that read as a
          // shimmering line once the camera moved. 0.12 costs a little contact
          // shadow tightness and removes it.
          normalBias: 0.12,
          shadowDistance: 70,
        },
      },
    };

    entities.skylight = {
      components: {
        Name: { value: 'Range Ambient' },
        Skylight: { color: [0.58, 0.66, 0.84], intensity: 0.34 },
      },
    };

    entities['sky-background'] = {
      components: {
        Name: { value: 'Range Sky' },
        SkyboxBackground: {
          equirect: guidText(assetGuid(PACKAGE_IDS.environment, 'environment/overcast')),
          mode: SKYBOX_MODE_CUBEMAP,
        },
      },
    };

    const spawnEuler = quat.eulerY(PLAYER_SPAWN.yaw);
    entities.camera = {
      components: {
        Name: { value: 'Pilot Camera' },
        Transform: {
          pos: [PLAYER_SPAWN.x, EYE_HEIGHT + 0.72, PLAYER_SPAWN.z],
          quat: [spawnEuler[0] ?? 0, spawnEuler[1] ?? 0, spawnEuler[2] ?? 0, spawnEuler[3] ?? 1],
        },
        Camera: {
          ...perspective({ fov: 1.28, aspect: 16 / 9, near: 0.05, far: 300 }),
          tonemap: TONEMAP_ACES_FILMIC,
          exposure: 0.55,
          antialias: ANTIALIAS_MSAA,
          // Threshold is scene-linear Rec.709, and the stripe emitter measures
          // 0.71 (emissive 0.9,0.35,0.03 x intensity 1.6) — a 1.05 threshold sat
          // above it, so bloom was enabled but never fired. 0.55 clears the lit
          // walls (linear ~0.10) and the floor (~0.25) while still catching the
          // emitters; intensity stays modest so the range reads instead of
          // turning into glow soup.
          // 0.5.0 renamed two knobs: bloomSoftKnee -> bloomSmoothWidth,
          // bloomScatter -> bloomRadius (same 0..1 ranges).
          bloom: BLOOM_ENABLED,
          bloomThreshold: 0.55,
          bloomIntensity: 0.45,
          bloomSmoothWidth: 0.5,
          bloomRadius: 0.4,
          clearColor: [0.07, 0.09, 0.12, 1],
        },
      },
    };

    entities.player = {
      components: {
        Name: { value: 'Pilot' },
        Transform: { pos: [PLAYER_SPAWN.x, PLAYER_SPAWN.y, PLAYER_SPAWN.z], quat: [0, 0, 0, 1] },
        RigidBody: { type: RigidBodyTypeValue.kinematic },
        Collider: {
          shape: ColliderShapeValue.capsule,
          radius: 0.35,
          halfHeight: 0.55,
          friction: 0.7,
          restitution: 0,
        },
        CharacterController: {
          offset: 0.03,
          maxSlopeClimbDeg: 50,
          minSlopeSlideDeg: 58,
          autoStepMaxHeight: 0.34,
          autoStepMinWidth: 0.16,
          snapToGroundDist: 0.22,
        },
      },
    };

    // View model: the CAR SMG mesh parented to the camera, plus the reticle.
    // `gun` stays an empty anchor — gameplay animates this node for recoil and
    // bob, so the mesh hangs off it and the muzzle flash off the mesh.
    // ---- the pilot's own body --------------------------------------------
    /**
     * Vanguard pilot (CC-BY), parented to the capsule so the camera is not a
     * floating lens: the sun casts a pilot-shaped shadow, and a future
     * third-person camera has something to frame.
     *
     * The glTF is authored Z-up in centimetres (183 units tall), so the
     * transform does two things at once: rotate -90 deg about X to reach Y-up,
     * and scale 0.01 to bring the body to 1.83 m. `pos.y` negates the capsule
     * centre (0.93) so the model's feet sit on the floor.
     *
     * Static on purpose: the engine's mesh asset carries no skin, so the
     * source's four animations are dropped at import. The bind pose is a
     * T-pose, which only shows up in the shadow silhouette.
     *
     * `Visibility: hidden` is the first-person half of the industry-standard
     * two-model split (viewmodel / worldmodel): the worldmodel is authored and
     * kept alive for shadows, reflections and a future third-person camera, but
     * it never rasterises into the first-person eye. Hiding it here is what
     * retires the old "camera sits inside the chest" workaround — the 18 cm
     * push-back below is now only a shadow offset, not a camera collision fix.
     *
     * The component is NOT authored here: scene packs reject the `Visibility`
     * token (`import-internal-error`), so gameplay.ts attaches it at runtime.
     */
    entities['pilot-body'] = {
      components: {
        Name: { value: 'Pilot Body' },
        Transform: {
          // Pushed back 18 cm behind the eye line: the camera then sits in
          // front of the chest instead of inside it, so a downward look shows a
          // body rather than the back faces of its own shoulders. The shift is
          // invisible in the shadow at this scale.
          pos: [0, -0.93, 0.18],
          quat: [-0.7071067811865476, 0, 0, 0.7071067811865476],
          scale: [0.01, 0.01, 0.01],
        },
        ChildOf: { parent: 'player' },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/vanguard-body')) },
        MeshRenderer: { materials: [] },
      },
    };
    entities.gun = {
      components: {
        Name: { value: 'Rifle' },
        Transform: { pos: [0.19, -0.15, -0.5], quat: [0, 0, 0, 1], scale: [0.5, 0.5, 0.5] },
        ChildOf: { parent: 'camera' },
      },
    };
    /**
     * CAR SMG (source OBJ units: 10.44 long, 3.44 tall, muzzle at +Z). The
     * transform is derived from the mesh bounds instead of hand-tuned numbers:
     *
     *   - 180 degrees about Y so the +Z muzzle points down -Z (camera forward),
     *   - GUN_MESH_SCALE brings the 10.44-unit body down to ~1.0 gun-local
     *     units, i.e. ~0.50 m after the rig's own 0.5,
     *   - the offsets then place the barrel tip at GUN_BARREL_Z_END and centre
     *     the body on the old receiver line (y -0.02).
     *
     * The authored albedo is applied 1:1 (no UV transform), so V is the
     * source's; flip it here if the texture ever reads upside down.
     */
    const GUN_MESH_SCALE = WEAPONS.car.viewScale[0];
    const GUN_BARREL_Z_END = -0.47;
    const GUN_BODY_CENTER_Y = -0.02;
    const gunCenterY = (CAR_SMG_BOUNDS.min[1] + CAR_SMG_BOUNDS.max[1]) / 2;
    entities['gun-car-smg'] = {
      components: {
        Name: { value: 'CAR SMG' },
        Transform: {
          pos: [
            0,
            GUN_BODY_CENTER_Y - gunCenterY * GUN_MESH_SCALE,
            GUN_BARREL_Z_END + CAR_SMG_BOUNDS.max[2] * GUN_MESH_SCALE,
          ],
          quat: [0, 1, 0, 0],
          scale: [GUN_MESH_SCALE, GUN_MESH_SCALE, GUN_MESH_SCALE],
        },
        ChildOf: { parent: 'gun' },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/gun/car-smg')) },
        MeshRenderer: { materials: [] },
      },
    };
    // The box parts and the procedural gloves are retired with the mesh swap:
    // hand-placed fingers cannot wrap a modelled grip without being modelled
    // too, and floating gloves read worse than a clean floating weapon.

    entities.muzzle = {
      components: {
        Name: { value: 'Muzzle Flash' },
        // Barrel tip of the CAR SMG in gun-local space: the tip sits at
        // GUN_BARREL_Z_END on the source's barrel axis (y ~1.32 authored), and
        // the flash hangs just past it.
        Transform: {
          pos: [
            // The CAR mesh is offset to the right in gun space; x=0 put the
            // flash ~90 px left of the barrel on screen.
            0.13,
            GUN_BODY_CENTER_Y + (1.32 - gunCenterY) * GUN_MESH_SCALE,
            GUN_BARREL_Z_END - 0.03,
          ],
          scale: [ZERO[0], ZERO[1], ZERO[2]],
        },
        ChildOf: { parent: 'gun' },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/muzzle')) },
        MeshRenderer: { materials: [] },
      },
    };

    // ---- secondary weapon: B3 Wingman ------------------------------------
    /**
     * The real Wingman mesh, decoded from the source STL. Authored units are
     * millimetres and the model lies on its side: 189.9 long on X with the
     * muzzle at -X, 112 tall on Y with the grip hanging to -Y, 36 thick on Z.
     *
     * The transform is derived from the bounds rather than hand-tuned:
     *   - -90 degrees about Y maps the -X muzzle onto -Z (camera forward) and
     *     leaves +Y as up,
     *   - WINGMAN_MESH_SCALE brings the 189.9-unit body to ~0.46 m after the
     *     rig's own 0.5 — a hand cannon that is visibly shorter than the rifle,
     *   - the offsets put the muzzle at WINGMAN_BARREL_Z_END, centre the
     *     receiver on the old box line and centre the slide thickness on X.
     *
     * `WEAPONS.wingman.viewScale` stays the one place that owns the node scale:
     * gameplay writes zeroes there to stow the slot.
     */
    const WINGMAN_MESH_SCALE = WEAPONS.wingman.viewScale[0];
    /** Degrees about Y for the view model: -90 is dead ahead, -76 cants it out. */
    const WINGMAN_VIEW_YAW = -76;
    const WINGMAN_BARREL_Z_END = -0.33;
    const WINGMAN_BODY_CENTER_Y = -0.02;
    const wingmanThicknessCenterZ = (WINGMAN_BOUNDS.min[2] + WINGMAN_BOUNDS.max[2]) / 2;
    const wingmanHeightCenterY = (WINGMAN_BOUNDS.min[1] + WINGMAN_BOUNDS.max[1]) / 2;
    entities['gun-wingman'] = {
      components: {
        Name: { value: 'B3 Wingman' },
        Transform: {
          pos: [
            wingmanThicknessCenterZ * WINGMAN_MESH_SCALE,
            WINGMAN_BODY_CENTER_Y - wingmanHeightCenterY * WINGMAN_MESH_SCALE,
            WINGMAN_BARREL_Z_END - WINGMAN_BOUNDS.min[0] * WINGMAN_MESH_SCALE,
          ],
          // -76 degrees about Y: the base -90 maps -X to -Z (barrel straight
          // away from the camera), and the extra 14 degrees cants the muzzle
          // out to the left so the frame and the cylinder show, which is how
          // the reference screenshot holds it. Straight-on read as a thin slab.
          quat: [0, Math.sin((WINGMAN_VIEW_YAW * Math.PI) / 360), 0, Math.cos((WINGMAN_VIEW_YAW * Math.PI) / 360)],
          scale: [WINGMAN_MESH_SCALE, WINGMAN_MESH_SCALE, WINGMAN_MESH_SCALE],
        },
        ChildOf: { parent: 'gun' },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/gun/wingman')) },
        MeshRenderer: { materials: [] },
      },
    };

    entities['muzzle-wingman'] = {
      components: {
        Name: { value: 'Wingman Muzzle Flash' },
        // On the barrel axis, just past the crown. The 14 degree cant in
        // WINGMAN_VIEW_YAW swings the barrel out of the node's -Z, so this is
        // the rotated crown position (not the straight-ahead one): recompute it
        // if that yaw changes.
        Transform: { pos: [-0.1, WINGMAN_BODY_CENTER_Y, -0.35], scale: [ZERO[0], ZERO[1], ZERO[2]] },
        ChildOf: { parent: 'gun' },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/muzzle')) },
        MeshRenderer: { materials: [] },
      },
    };

    // The reticle is DOM-owned now (HUD layer), so the scene ships no 3D cross.

    entities.impact = {
      components: {
        Name: { value: 'Impact Marker' },
        Transform: { pos: [0, -50, 0], scale: [0, 0, 0] },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/impact')) },
        MeshRenderer: { materials: [] },
      },
    };

    // Frag grenade bodies. One per carried frag: both can be in flight at
    // once, so each needs its own entity. Gameplay scales them to zero when
    // nothing is in the air.
    entities['frag'] = {
      components: {
        Name: { value: 'Frag Grenade' },
        Transform: { pos: [0, -50, 0], scale: [0, 0, 0] },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/tracer')) },
        MeshRenderer: { materials: [] },
      },
    };

    entities['frag-1'] = {
      components: {
        Name: { value: 'Frag Grenade 2' },
        Transform: { pos: [0, -50, 0], scale: [0, 0, 0] },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/tracer')) },
        MeshRenderer: { materials: [] },
      },
    };

    // Detonation flash: a big camera-facing card gameplay billboards at the
    // blast point for a couple of frames, same trick as the impact marker.
    entities['boom'] = {
      components: {
        Name: { value: 'Frag Explosion' },
        Transform: { pos: [0, -50, 0], scale: [0, 0, 0] },
        MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/impact')) },
        MeshRenderer: { materials: [] },
      },
    };

    // Pilot tracer pool: every round the player fires is drawn as a fast
    // streak that flies muzzle → impact at the weapon's own speed. Damage
    // stays hitscan (the verdict lands on the trigger frame, Titanfall 2
    // style); these four slots are pure visuals. Round-robin reuse, so a
    // CAR burst always has a free slot even with two rounds in flight.
    for (let i = 0; i < 4; i++) {
      entities[`tracer-${i}`] = {
        components: {
          Name: { value: `Pilot Tracer ${i}` },
          Transform: { pos: [0, -50, 0], scale: [0, 0, 0] },
          MeshFilter: { assetHandle: guidText(assetGuid(PACKAGE_IDS.geometry, 'mesh/tracer')) },
          MeshRenderer: { materials: [] },
        },
      };
    }

    return ok({ 'scene/range': { kind: 'scene', entities } });
  },
});
