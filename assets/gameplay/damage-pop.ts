/**
 * Damage-number placement.
 *
 * The presentation realm owns the DOM but knows nothing about the camera, so
 * the world position of a hit is projected here, in the realm that owns the
 * camera, and only a screen percentage crosses the port. Keeping the maths
 * pure is what makes it testable without a renderer: every case below is a
 * quaternion plus a point, not a frame.
 */

export type Vec3 = readonly [number, number, number];

/** Camera axes in world space, derived from the rendered orientation. */
export interface ViewBasis {
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
}

/** A projected point, in percent of the viewport (0..100, left/top origin). */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
  /** False when the point sits behind the near plane and had to be clamped. */
  readonly onScreen: boolean;
}

const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value));
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Rotate a vector by a unit quaternion (x, y, z, w). */
function rotate(q: ArrayLike<number>, v: Vec3): Vec3 {
  const qx = q[0] ?? 0;
  const qy = q[1] ?? 0;
  const qz = q[2] ?? 0;
  const qw = q[3] ?? 1;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

/**
 * Camera axes for a camera quaternion. The engine's cameras look down local
 * -Z with +Y up, so the basis is just the rotated local axes; roll is included
 * for free, which matters because a wall run banks the view.
 */
export function viewBasis(quat: ArrayLike<number>): ViewBasis {
  return {
    forward: rotate(quat, [0, 0, -1]),
    right: rotate(quat, [1, 0, 0]),
    up: rotate(quat, [0, 1, 0]),
  };
}

/**
 * Perspective projection of a world point onto the HUD.
 *
 * `fovY` is the vertical field of view in radians and `aspect` the viewport
 * width / height, matching the engine's Camera columns. Points behind the eye
 * cannot be projected, so they collapse onto the crosshair and report
 * `onScreen: false` instead of flying off to a mirrored position.
 */
export function projectToScreen(
  eye: Vec3,
  basis: ViewBasis,
  point: Vec3,
  fovY: number,
  aspect: number,
): ScreenPoint {
  const rel: Vec3 = [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]];
  const depth = dot(rel, basis.forward);
  if (!(depth > 0.05)) return { x: 50, y: 50, onScreen: false };
  const tanHalf = Math.tan(fovY / 2);
  if (!(tanHalf > 0)) return { x: 50, y: 50, onScreen: false };
  // A zero/NaN aspect would collapse the horizontal axis; 16:9 is the scene's
  // authored value and the honest fallback for a camera that has not synced.
  const safeAspect = Number.isFinite(aspect) && aspect > 0.01 ? aspect : 16 / 9;
  const ndcX = dot(rel, basis.right) / depth / (tanHalf * safeAspect);
  const ndcY = dot(rel, basis.up) / depth / tanHalf;
  const x = 50 + ndcX * 50;
  const y = 50 - ndcY * 50;
  return {
    x: clamp(x, 3, 97),
    y: clamp(y, 3, 97),
    onScreen: x >= 0 && x <= 100 && y >= 0 && y <= 100,
  };
}
