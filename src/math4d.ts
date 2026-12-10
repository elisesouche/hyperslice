import { Matrix4, Vector4 } from 'three';

/** World "up". Every entity's hyperplane contains it, so gravity/floors stay sane. */
export const UP = new Vector4(0, 1, 0, 0);

export function v4(x = 0, y = 0, z = 0, w = 0): Vector4 {
  return new Vector4(x, y, z, w);
}

/**
 * Rotate the pair (a, b) by `angle` inside the plane they span:
 *   a' =  a cos + b sin
 *   b' =  b cos - a sin
 * Both vectors are mutated. With (forward, right) this is a yaw,
 * with (forward, normal) it tilts your slice into the 4th dimension.
 */
export function rotatePair(a: Vector4, b: Vector4, angle: number): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const ax = a.x, ay = a.y, az = a.z, aw = a.w;
  a.set(ax * c + b.x * s, ay * c + b.y * s, az * c + b.z * s, aw * c + b.w * s);
  b.set(b.x * c - ax * s, b.y * c - ay * s, b.z * c - az * s, b.w * c - aw * s);
}

/** Drop the vertical component (keeps a vector in the horizontal XZW 3-space). */
export function flat(v: Vector4): Vector4 {
  v.y = 0;
  return v;
}

/** Gram-Schmidt on three horizontal (XZW) vectors to fight numerical drift. */
export function orthonormalizeXZW(f: Vector4, r: Vector4, n: Vector4): void {
  flat(f).normalize();
  flat(r).addScaledVector(f, -r.dot(f)).normalize();
  flat(n).addScaledVector(f, -n.dot(f)).addScaledVector(r, -n.dot(r)).normalize();
}

/**
 * Rotate unit vector `v` toward unit vector `target` by at most `maxAngle`
 * (great-circle step). Mutates `v`.
 */
export function rotateToward(v: Vector4, target: Vector4, maxAngle: number): void {
  const d = Math.max(-1, Math.min(1, v.dot(target)));
  const angle = Math.acos(d);
  if (angle < 1e-5) return;
  const step = Math.min(maxAngle, angle);
  const perp = target.clone().addScaledVector(v, -d);
  if (perp.lengthSq() < 1e-10) return;
  perp.normalize();
  v.multiplyScalar(Math.cos(step)).addScaledVector(perp, Math.sin(step)).normalize();
}

/** Angle between two hyperplanes given their unit normals (0..PI/2). */
export function sliceAngle(n1: Vector4, n2: Vector4): number {
  return Math.acos(Math.min(1, Math.abs(n1.dot(n2))));
}

export type Plane4 = 'xy' | 'xz' | 'xw' | 'yz' | 'yw' | 'zw';

const AXIS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3 };

/** A 4x4 rotation in a single coordinate plane. Matrix4 is used as a plain 4D linear map. */
export function planeRotation(plane: Plane4, angle: number): Matrix4 {
  const i = AXIS[plane[0]];
  const j = AXIS[plane[1]];
  const m = new Matrix4(); // identity
  const e = m.elements; // column-major: e[col * 4 + row]
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  e[i * 4 + i] = c;
  e[j * 4 + i] = -s; // row i, col j
  e[i * 4 + j] = s; // row j, col i
  e[j * 4 + j] = c;
  return m;
}

export function dist4(a: Vector4, b: Vector4): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z, a.w - b.w);
}
