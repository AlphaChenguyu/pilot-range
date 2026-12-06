import { createBoxGeometry, meshFromInterleaved } from '@forgeax/engine/geometry';
import { definePack } from '@forgeax/engine/pack/source';
import { ok, err, AssetError, type Result, type AssetGuid, type MeshAsset } from '@forgeax/engine/types';
import { assetGuid, PACKAGE_IDS } from './shared/asset-refs.ts';
import { CURVED_WALLS, CURVE_CHORD, LEVEL_BOXES, type LevelBox } from './gameplay/level.ts';
import { CAR_SMG_INDICES, CAR_SMG_VERTICES } from './gun/car-smg.mesh.ts';
import { WINGMAN_INDICES, WINGMAN_VERTICES } from './gun/wingman.mesh.ts';
import {
  VANGUARD_BODY_INDICES,
  VANGUARD_BODY_VERTICES,
} from './gun/vanguard-body.mesh.ts';

/**
 * ProBuilder-style greybox geometry: a box whose per-face UVs are baked in
 * local metres. One texture tile == one metre, grid lines land on every
 * metre and on the face's own boundaries — the unit-cube + world-triplanar
 * approach could not align a face's grid to the face's edges.
 */
function createMetreBoxGeometry(
  width: number,
  height: number,
  depth: number,
): Result<MeshAsset, AssetError> {
  if (width <= 0 || height <= 0 || depth <= 0) {
    return err(
      new AssetError({
        code: 'asset-parse-failed',
        expected: 'all extents > 0',
        hint: `metre box needs positive extents, got ${width}x${height}x${depth}`,
      }),
    );
  }
  const hw = width / 2;
  const hh = height / 2;
  const hd = depth / 2;

  type Face = {
    readonly normal: readonly [number, number, number];
    readonly origin: readonly [number, number, number];
    readonly uDir: readonly [number, number, number];
    readonly vDir: readonly [number, number, number];
    readonly uSize: number;
    readonly vSize: number;
  };

  // u x v == normal on every face, so triangle winding stays CCW outward.
  const faces: readonly Face[] = [
    // +X
    { normal: [1, 0, 0], origin: [hw, -hh, hd], uDir: [0, 0, -1], vDir: [0, 1, 0], uSize: depth, vSize: height },
    // -X
    { normal: [-1, 0, 0], origin: [-hw, -hh, -hd], uDir: [0, 0, 1], vDir: [0, 1, 0], uSize: depth, vSize: height },
    // +Y
    { normal: [0, 1, 0], origin: [-hw, hh, hd], uDir: [1, 0, 0], vDir: [0, 0, -1], uSize: width, vSize: depth },
    // -Y
    { normal: [0, -1, 0], origin: [-hw, -hh, -hd], uDir: [1, 0, 0], vDir: [0, 0, 1], uSize: width, vSize: depth },
    // +Z
    { normal: [0, 0, 1], origin: [-hw, -hh, hd], uDir: [1, 0, 0], vDir: [0, 1, 0], uSize: width, vSize: height },
    // -Z
    { normal: [0, 0, -1], origin: [hw, -hh, -hd], uDir: [-1, 0, 0], vDir: [0, 1, 0], uSize: width, vSize: height },
  ];

  const floats = 8;
  const vertices = new Float32Array(faces.length * 4 * floats);
  const indices = new Uint16Array(faces.length * 6);
  let v = 0;
  let t = 0;
  for (const face of faces) {
    const corner = (u: number, vv: number): readonly [number, number, number] => [
      face.origin[0] + face.uDir[0] * face.uSize * u + face.vDir[0] * face.vSize * vv,
      face.origin[1] + face.uDir[1] * face.uSize * u + face.vDir[1] * face.vSize * vv,
      face.origin[2] + face.uDir[2] * face.uSize * u + face.vDir[2] * face.vSize * vv,
    ];
    const quad: readonly [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const base = v;
    for (const [u, vv] of quad) {
      const [x, y, z] = corner(u, vv);
      vertices[v * floats + 0] = x;
      vertices[v * floats + 1] = y;
      vertices[v * floats + 2] = z;
      vertices[v * floats + 3] = face.normal[0];
      vertices[v * floats + 4] = face.normal[1];
      vertices[v * floats + 5] = face.normal[2];
      // UV in metres: the grid texture tiles once per world metre and the
      // face's own edges sit at exact tile boundaries for integer extents.
      vertices[v * floats + 6] = u * face.uSize;
      vertices[v * floats + 7] = vv * face.vSize;
      v += 1;
    }
    // CCW outward winding, matching the engine's own box factory:
    // quad indices are a=(0,0) b=(1,0) d=(1,1) c=(0,1), emitted as
    // (a,b,d) + (a,d,c). Emitting the mirrored order (a,d,b)+(a,c,d) puts
    // the front faces on the inside, so backface culling punches a hole
    // through every block — you would see straight into its interior.
    indices[t] = base;
    indices[t + 1] = base + 1;
    indices[t + 2] = base + 2;
    indices[t + 3] = base;
    indices[t + 4] = base + 2;
    indices[t + 5] = base + 3;
    t += 6;
  }
  return meshFromInterleaved(vertices, indices);
}

function withMaterial(mesh: MeshAsset, material: AssetGuid, sourceKey: string): MeshAsset {
  return {
    ...mesh,
    materialSlots: [{ slotName: 'surface', sourceKey, defaultMaterial: material }],
  };
}

/**
 * Curved (arc) wall geometry, authored in the same "UV in metres" convention
 * as the greybox: one texture tile == one metre, with arc length and height
 * as the u/v axes. Normals are per-vertex radial, so the surface shades as a
 * smooth curve. The tessellation uses the same CURVE_CHORD as the collider
 * ring, so what you see and what the controller touches are the same polygon.
 *
 * Local frame: the cylinder centre is the origin, Y is world up. Faces:
 * inner (concave), outer (convex), top, and the two radial end caps. The
 * bottom is skipped — the wall sits on the floor.
 */
function createArcWallGeometry(
  innerR: number,
  outerR: number,
  height: number,
  a0: number,
  a1: number,
  segments: number,
): Result<MeshAsset, AssetError> {
  if (!(innerR > 0) || !(outerR > innerR) || !(height > 0) || !(a1 > a0) || segments < 2) {
    return err(
      new AssetError({
        code: 'asset-parse-failed',
        expected: 'innerR>0, outerR>innerR, height>0, a1>a0, segments>=2',
        hint: `arc wall got r ${innerR}..${outerR}, h ${height}, a ${a0}..${a1}, seg ${segments}`,
      }),
    );
  }
  type Corner = {
    readonly p: readonly [number, number, number];
    readonly n: readonly [number, number, number];
  };
  const verts: number[] = [];
  const indices: number[] = [];
  let v = 0;
  const pushQuad = (corners: readonly Corner[], uvs: readonly (readonly [number, number])[]) => {
    // corners are a=(0,0) b=(1,0) c=(1,1) d=(0,1); u x v == normal keeps the
    // triangle winding CCW outward (same contract as the metre box).
    for (let i = 0; i < 4; i += 1) {
      const corner = corners[i]!;
      const [u, vv] = uvs[i]!;
      verts.push(
        corner.p[0],
        corner.p[1],
        corner.p[2],
        corner.n[0],
        corner.n[1],
        corner.n[2],
        u,
        vv,
      );
    }
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
  };
  const point = (r: number, a: number, y: number): readonly [number, number, number] => [
    r * Math.cos(a),
    y,
    r * Math.sin(a),
  ];
  const radial = (a: number, inward: boolean): readonly [number, number, number] => [
    inward ? -Math.cos(a) : Math.cos(a),
    0,
    inward ? -Math.sin(a) : Math.sin(a),
  ];

  const step = (a1 - a0) / segments;
  for (let i = 0; i < segments; i += 1) {
    const t0 = a0 + i * step;
    const t1 = t0 + step;
    const uIn0 = i * innerR * step;
    const uIn1 = uIn0 + innerR * step;
    const uOut0 = (segments - i) * outerR * step;
    const uOut1 = uOut0 - outerR * step;
    const thick = outerR - innerR;

    // Inner (concave) face: u along +theta, v up -> inward normal.
    pushQuad(
      [
        { p: point(innerR, t0, 0), n: radial(t0, true) },
        { p: point(innerR, t1, 0), n: radial(t1, true) },
        { p: point(innerR, t1, height), n: radial(t1, true) },
        { p: point(innerR, t0, height), n: radial(t0, true) },
      ],
      [
        [uIn0, 0],
        [uIn1, 0],
        [uIn1, height],
        [uIn0, height],
      ],
    );
    // Outer (convex) face: u along -theta, v up -> outward normal.
    pushQuad(
      [
        { p: point(outerR, t1, 0), n: radial(t1, false) },
        { p: point(outerR, t0, 0), n: radial(t0, false) },
        { p: point(outerR, t0, height), n: radial(t0, false) },
        { p: point(outerR, t1, height), n: radial(t1, false) },
      ],
      [
        [uOut1, 0],
        [uOut0, 0],
        [uOut0, height],
        [uOut1, height],
      ],
    );
    // Top: u along +theta, v radially outward -> up normal.
    pushQuad(
      [
        { p: point(innerR, t0, height), n: [0, 1, 0] },
        { p: point(innerR, t1, height), n: [0, 1, 0] },
        { p: point(outerR, t1, height), n: [0, 1, 0] },
        { p: point(outerR, t0, height), n: [0, 1, 0] },
      ],
      [
        [uIn0, 0],
        [uIn1, 0],
        [uIn1, thick],
        [uIn0, thick],
      ],
    );
  }
  // End caps: u runs radially (inward on the a0 cap, outward on the a1 cap),
  // v up; u x v gives the ±tangent outward normal of each cap.
  const tangentNormal = (a: number, atA1: boolean): readonly [number, number, number] => [
    atA1 ? -Math.sin(a) : Math.sin(a),
    0,
    atA1 ? Math.cos(a) : -Math.cos(a),
  ];
  const thick = outerR - innerR;
  pushQuad(
    [
      { p: point(outerR, a0, 0), n: tangentNormal(a0, false) },
      { p: point(innerR, a0, 0), n: tangentNormal(a0, false) },
      { p: point(innerR, a0, height), n: tangentNormal(a0, false) },
      { p: point(outerR, a0, height), n: tangentNormal(a0, false) },
    ],
    [
      [0, 0],
      [thick, 0],
      [thick, height],
      [0, height],
    ],
  );
  pushQuad(
    [
      { p: point(innerR, a1, 0), n: tangentNormal(a1, true) },
      { p: point(outerR, a1, 0), n: tangentNormal(a1, true) },
      { p: point(outerR, a1, height), n: tangentNormal(a1, true) },
      { p: point(innerR, a1, height), n: tangentNormal(a1, true) },
    ],
    [
      [0, 0],
      [thick, 0],
      [thick, height],
      [0, height],
    ],
  );

  return meshFromInterleaved(new Float32Array(verts), new Uint16Array(indices));
}

const meshFor = (mesh: MeshAsset, material: string) =>
  withMaterial(mesh, assetGuid(PACKAGE_IDS.materials, material), `pilot-range:${material}`);

export default definePack({
  schemaVersion: '2.0.0',
  packageId: PACKAGE_IDS.geometry,
  name: 'Pilot Range / Geometry',
  build: () => {
    const unit = createBoxGeometry(1, 1, 1);
    if (!unit.ok) return unit;
    // VFX card: two quads crossed at 90 degrees, indexed from both sides.
    // A single quad disappears edge-on (and an unblended quad is just a
    // rectangle), whereas crossed cards read as a small volume from any angle
    // - the standard trick for an untextured flash. Unit-sized, so the entity
    // transform is the sprite's width/height.
    const cardVerts = [
      // A: XY plane
      -0.5, -0.5, 0, 0, 0, 1, 0, 0,
      0.5, -0.5, 0, 0, 0, 1, 1, 0,
      0.5, 0.5, 0, 0, 0, 1, 1, 1,
      -0.5, 0.5, 0, 0, 0, 1, 0, 1,
      // B: YZ plane
      0, -0.5, -0.5, 1, 0, 0, 0, 0,
      0, -0.5, 0.5, 1, 0, 0, 1, 0,
      0, 0.5, 0.5, 1, 0, 0, 1, 1,
      0, 0.5, -0.5, 1, 0, 0, 0, 1,
    ];
    const cardIdx = [
      0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7, 4, 6, 5, 4, 7, 6,
    ];
    const card = meshFromInterleaved(new Float32Array(cardVerts), new Uint16Array(cardIdx));
    if (!card.ok) return card;

    const entries: Record<string, MeshAsset> = {
      // Props that do not carry the greybox grid keep the unit cube.
      'mesh/edge': meshFor(unit.value, 'material/edge'),
      'mesh/stripe': meshFor(unit.value, 'material/stripe'),
      'mesh/gun': meshFor(unit.value, 'material/gun'),
      'mesh/gun-accent': meshFor(unit.value, 'material/gun-accent'),
      'mesh/muzzle': meshFor(card.value, 'material/muzzle'),
      'mesh/impact': meshFor(card.value, 'material/impact'),
      'mesh/reticle': meshFor(unit.value, 'material/reticle'),
      // View-model hands and target dummies are simple props: the unit cube is
      // exactly right, the entity transform carries their size.
      'mesh/hand': meshFor(unit.value, 'material/hand'),
      'mesh/sleeve': meshFor(unit.value, 'material/sleeve'),
      'mesh/enemy-body': meshFor(unit.value, 'material/enemy-body'),
      'mesh/enemy-head': meshFor(unit.value, 'material/enemy-head'),
      'mesh/enemy-visor': meshFor(unit.value, 'material/enemy-visor'),
      'mesh/enemy-body-heavy': meshFor(unit.value, 'material/enemy-body-heavy'),
      'mesh/enemy-head-heavy': meshFor(unit.value, 'material/enemy-head-heavy'),
      'mesh/enemy-visor-heavy': meshFor(unit.value, 'material/enemy-visor-heavy'),
      'mesh/enemy-body-marksman': meshFor(unit.value, 'material/enemy-body-marksman'),
      'mesh/enemy-head-marksman': meshFor(unit.value, 'material/enemy-head-marksman'),
      'mesh/enemy-visor-marksman': meshFor(unit.value, 'material/enemy-visor-marksman'),
      'mesh/enemy-gun': meshFor(unit.value, 'material/enemy-gun'),
      // Incoming-round tracer: a unit cube stretched along its local -Z by gameplay.
      'mesh/tracer': meshFor(unit.value, 'material/tracer'),
    };

    // One grid-aligned mesh per level box, sized exactly (no entity scaling).
    for (const entry of LEVEL_BOXES) {
      const mesh = createMetreBoxGeometry(
        entry.half[0] * 2,
        entry.half[1] * 2,
        entry.half[2] * 2,
      );
      if (!mesh.ok) return mesh;
      entries[`mesh/level/${entry.key}`] = meshFor(mesh.value, `material/${entry.material}`);
    }

    // One true-arc mesh per curved wall (cylinder-centred local frame).
    for (const wall of CURVED_WALLS) {
      const mesh = createArcWallGeometry(
        wall.innerR,
        wall.outerR,
        wall.y1 - wall.y0,
        wall.a0,
        wall.a1,
        // Same segment count as the collider ring in scene.pack.ts: both derive
        // it from CURVE_CHORD at the wall's mid radius, so the visible polygon
        // and the collision polygon are identical.
        Math.max(12, Math.ceil(((wall.a1 - wall.a0) * ((wall.innerR + wall.outerR) / 2)) / CURVE_CHORD)),
      );
      if (!mesh.ok) return mesh;
      entries[`mesh/level/${wall.key}`] = meshFor(mesh.value, `material/${wall.material}`);
    }

    // First-person weapon: the actual Titanfall 2 CAR SMG LOD0 mesh, generated
    // from its source OBJ by scripts/import-car-smg.mjs. It keeps the authored
    // vertex layout (position + normal + uv, V as exported) so the albedo maps
    // 1:1; scene.pack.ts owns the scale, orientation and offset.
    const carSmg = meshFromInterleaved(CAR_SMG_VERTICES, CAR_SMG_INDICES);
    if (!carSmg.ok) return carSmg;
    entries['mesh/gun/car-smg'] = meshFor(carSmg.value, 'material/gun-car');

    /**
     * The pilot's own body, converted from the CC-BY Vanguard glTF by
     * scripts/import-glb-mesh.mjs. The engine's mesh asset is a static vertex
     * buffer, so the skin and the four animations in the source are dropped
     * here on purpose: this model is for the shadow and for any future
     * third-person camera, not for animation.
     */
    const vanguardBody = meshFromInterleaved(VANGUARD_BODY_VERTICES, VANGUARD_BODY_INDICES);
    if (!vanguardBody.ok) return vanguardBody;
    entries['mesh/vanguard-body'] = meshFor(vanguardBody.value, 'material/vanguard-body');
    // The visor sits above the height cut, so it is not shipped at all: an
    // empty primitive fails asset-parse, and there is nothing up there to see.


    // Secondary weapon: the Wingman mesh decoded from the source STL. It has
    // no UVs (STL carries none), so it is drawn with a flat gunmetal material
    // instead of an albedo — the same choice as the greybox props.
    const wingman = meshFromInterleaved(WINGMAN_VERTICES, WINGMAN_INDICES);
    if (!wingman.ok) return wingman;
    entries['mesh/gun/wingman'] = meshFor(wingman.value, 'material/gun-wingman');

    return ok(entries);
  },
});
