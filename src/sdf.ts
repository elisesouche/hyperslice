import { Vector4 } from 'three';
import { Prim, PrimType } from './level';

/**
 * CPU mirror of the shader's distance functions (src/shader.ts).
 * Keep the two in sync: the constants below are also injected into the shader.
 */

export const BODY = {
  radius: 0.38,
  segA: 0.45,
  segB: 1.45,
  headY: 1.78,
  headR: 0.24,
  /** Half-thickness of every creature along its own hyperplane normal. */
  thick: 0.15,
};
export const BULLET_R = 0.12;
/**
 * Bullet trails: the path a bullet covered in its last `time` game seconds (so length shows
 * speed, and a frozen bullet keeps its trail). Purely visual: they exist only in the shader's
 * glow pass, never in any distance function, so collision, hits and line of sight ignore them.
 * `maxLen` is also the range of the 8-bit trail encoding (see render.ts).
 */
export const BULLET_TRAIL = {
  time: 0.3,
  maxLen: 4,
  /** Radius of the bright core at the head end; it tapers to 0 at the tail. */
  radius: 0.06,
};
/** Height of the ceiling plane (the floor is y = 0). */
export const CEILING_Y = 5;

const q = new Vector4();
const t = new Vector4();

export function primSDF(prim: Prim, p: Vector4): number {
  q.copy(p).sub(prim.pos).applyMatrix4(prim.invRot);
  const s = prim.size;
  switch (prim.type) {
    case PrimType.TwistBox: {
      const a = prim.twist[0] * q.y + prim.twist[1] * q.w;
      const c = Math.cos(a), sn = Math.sin(a);
      const x = c * q.x - sn * q.z, z = sn * q.x + c * q.z;
      const dx = Math.abs(x) - s.x, dy = Math.abs(q.y) - s.y;
      const dz = Math.abs(z) - s.z, dw = Math.abs(q.w) - s.w;
      const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0), Math.max(dw, 0));
      return (outside + Math.min(Math.max(dx, dy, dz, dw), 0)) * twistLipschitz(prim);
    }
    case PrimType.HyperSphere:
      return q.length() - s.x;
    case PrimType.HyperBox: {
      const dx = Math.abs(q.x) - s.x, dy = Math.abs(q.y) - s.y;
      const dz = Math.abs(q.z) - s.z, dw = Math.abs(q.w) - s.w;
      const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0), Math.max(dw, 0));
      return outside + Math.min(Math.max(dx, dy, dz, dw), 0);
    }
    case PrimType.DuoCylinder: {
      const a = Math.hypot(q.x, q.z) - s.x;
      const b = Math.hypot(q.y, q.w) - s.y;
      return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0);
    }
    case PrimType.Pillar: {
      const a = Math.hypot(q.x, q.z, q.w) - s.x;
      const b = Math.abs(q.y) - s.y;
      return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0);
    }
  }
}

/**
 * The twist bends space, so the raw box distance overestimates by up to
 * sqrt(1 + k^2 r^2) (k: twist rate, r: largest XZ radius). Scale it down to stay safe.
 */
export function twistLipschitz(prim: Prim): number {
  const k2 = prim.twist[0] ** 2 + prim.twist[1] ** 2;
  const r2 = prim.size.x ** 2 + prim.size.z ** 2;
  return 1 / Math.sqrt(1 + k2 * r2);
}

/** Floor and ceiling planes plus every primitive (the planes are optional). */
export function worldSDF(p: Vector4, prims: Prim[], includeFloor = true): number {
  let d = includeFloor ? Math.min(p.y, CEILING_Y - p.y) : Infinity;
  for (const prim of prims) d = Math.min(d, primSDF(prim, p));
  return d;
}

/**
 * A creature: a 3D capsule + head living in the hyperplane through `feet`
 * with normal `normal`, thickened by BODY.thick along that normal.
 */
export function bodySDF(p: Vector4, feet: Vector4, normal: Vector4, scale = 1): number {
  q.copy(p).sub(feet);
  const a = q.dot(normal);
  q.addScaledVector(normal, -a); // project into the creature's hyperplane
  t.copy(q);
  t.y -= Math.min(Math.max(t.y, BODY.segA), BODY.segB);
  const body = t.length() - BODY.radius * scale;
  t.copy(q);
  t.y -= BODY.headY;
  const head = t.length() - BODY.headR * scale;
  return Math.max(Math.min(body, head), Math.abs(a) - BODY.thick);
}

/** Numerical 4D gradient of the world (without floor). */
export function worldGradient(p: Vector4, prims: Prim[], out = new Vector4()): Vector4 {
  const e = 0.01;
  const s = p.clone();
  const comp = (i: number) => {
    s.copy(p).setComponent(i, p.getComponent(i) + e);
    const a = worldSDF(s, prims, false);
    s.copy(p).setComponent(i, p.getComponent(i) - e);
    return a - worldSDF(s, prims, false);
  };
  return out.set(comp(0), comp(1), comp(2), comp(3));
}

/** True if the straight 4D segment a→b doesn't pass through world geometry. */
export function lineOfSight(a: Vector4, b: Vector4, prims: Prim[]): boolean {
  const dir = b.clone().sub(a);
  const len = dir.length();
  dir.divideScalar(len);
  const p = new Vector4();
  let s = 0;
  for (let i = 0; i < 64 && s < len; i++) {
    p.copy(a).addScaledVector(dir, s);
    const d = worldSDF(p, prims, false);
    if (d < 0.03) return false;
    s += Math.max(d, 0.05);
  }
  return true;
}

/**
 * Half-width of a primitive measured along a direction: the support function of the
 * shape for unit vector `nLocal` (given in the primitive's local frame). A primitive
 * intersects a hyperplane iff |distance from its centre to the plane| <= this.
 */
export function primExtentAlong(prim: Prim, nLocal: Vector4): number {
  const s = prim.size;
  const n = nLocal;
  switch (prim.type) {
    case PrimType.HyperSphere:
      return s.x;
    case PrimType.HyperBox:
      return s.x * Math.abs(n.x) + s.y * Math.abs(n.y) + s.z * Math.abs(n.z) + s.w * Math.abs(n.w);
    case PrimType.DuoCylinder:
      return s.x * Math.hypot(n.x, n.z) + s.y * Math.hypot(n.y, n.w);
    case PrimType.Pillar:
      return s.x * Math.hypot(n.x, n.z, n.w) + s.y * Math.abs(n.y);
    case PrimType.TwistBox: // any rotation of the XZ section
      return Math.hypot(s.x, s.z) * Math.hypot(n.x, n.z) + s.y * Math.abs(n.y) + s.w * Math.abs(n.w);
  }
}

/** Radius of a 4D ball around the primitive's centre that contains all of it. */
export function primBoundRadius(prim: Prim): number {
  const s = prim.size;
  switch (prim.type) {
    case PrimType.HyperSphere:
      return s.x;
    case PrimType.HyperBox:
    case PrimType.TwistBox:
      return s.length();
    case PrimType.DuoCylinder:
    case PrimType.Pillar:
      return Math.hypot(s.x, s.y);
  }
}
