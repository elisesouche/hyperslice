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

// --- Creatures (enemies) ---------------------------------------------------------------
// An enemy is a 3D shape living in its own hyperplane (normal `normal`, facing `fwd`, both
// horizontal and orthogonal), thickened by BODY.thick along the normal like the player.
// Its shape is written in local coordinates c = (side, up, forward), side = n × fwd in XZW.
// The shader has a GLSL copy of everything below (creature3D in shader.ts): keep them in sync.

export enum Kind {
  /** Little robot: puck body on four IK legs, turret on top. Phase = gait (advances with distance). */
  Strider = 0,
  /** Metaball shell around a core; turns its slice toward yours at 15°/s. Immune to shots from (nearly) its own
   *  slice: only a hit on its hatched cut (shooter tilted > 20°) kills. Phase = time alive. */
  Blob = 1,
  /** Stalk, core and two gimbal rings; its slice sweeps at a fixed rate. Phase = sweep angle. */
  Sentinel = 2,
}

/** Per-kind constants. bound: [centre height, radius] of a ball holding the whole 3D shape;
 *  eye: where it sees and fires from; rim: typical surface radius (outline width in the shader);
 *  glow: [y0, y1, radius] of the segment the ana/kata halo is measured from. */
export const CREATURE = [
  { bound: [0.7, 1.5], eye: 1.2, rim: 0.2, glow: [0.6, 1.0, 0.5] },
  { bound: [0.85, 1.1], eye: 0.8, rim: 0.45, glow: [0.7, 0.9, 0.55] },
  { bound: [1.0, 1.45], eye: 1.45, rim: 0.2, glow: [0.4, 1.5, 0.3] },
] as const;
export const CREATURE_MAX_R = Math.max(...CREATURE.map((c) => c.bound[1]));

export const STRIDER = {
  hipY: 0.95, hipR: 0.38, footR: 1.0, stride: 0.22, lift: 0.2, thigh: 0.62, shin: 0.78,
  bodyR: 0.4, bodyH: 0.1, bodyRound: 0.1, legR: 0.06,
};
export const BLOB = { y: 0.75, r: 0.55, coreR: 0.24, k: 0.28 };
export const SENTINEL = { coreY: 1.45, coreR: 0.24, ring1: 0.62, ring2: 0.45, ringR: 0.05 };

export interface CreatureState {
  shape: Kind;
  pos: Vector4;
  normal: Vector4;
  fwd: Vector4;
  phase: number;
  scale: number;
}

type V3 = [number, number, number];
const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
function capsule(p: V3, a: V3, b: V3, r: number): number {
  const pax = p[0] - a[0], pay = p[1] - a[1], paz = p[2] - a[2];
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const h = Math.min(Math.max((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz), 0), 1);
  return len3(pax - bax * h, pay - bay * h, paz - baz * h) - r;
}
function smin(a: number, b: number, k: number): number {
  const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1);
  return b + (a - b) * h - k * h * (1 - h);
}
/** Torus in the xz plane (axis y). */
function torusY(x: number, y: number, z: number, R: number, r: number): number {
  return Math.hypot(Math.hypot(x, z) - R, y) - r;
}

/** Strider leg i: hip, knee, foot in local coordinates (2-bone IK, knee up and outward). */
export function striderLeg(i: number, ph: number): [V3, V3, V3] {
  const S = STRIDER;
  const bob = 0.04 * Math.sin(ph * 2);
  const a = Math.PI / 4 + (i * Math.PI) / 2;
  const dx = Math.cos(a), dz = Math.sin(a);
  const lph = ph + (i % 2 === 0 ? 0 : Math.PI);
  const hip: V3 = [dx * S.hipR, S.hipY + bob - 0.02, dz * S.hipR];
  const foot: V3 = [dx * S.footR, S.lift * Math.max(0, Math.cos(lph)), dz * S.footR + S.stride * Math.sin(lph)];
  let hx = foot[0] - hip[0], hy = foot[1] - hip[1], hz = foot[2] - hip[2];
  const hl = len3(hx, hy, hz);
  const D = Math.min(hl, S.thigh + S.shin - 0.001);
  hx /= hl; hy /= hl; hz /= hl;
  // bend direction: up + outward, made orthogonal to hip→foot
  let bx = dx * 0.6, by = 0.8, bz = dz * 0.6;
  const bd = bx * hx + by * hy + bz * hz;
  bx -= bd * hx; by -= bd * hy; bz -= bd * hz;
  const bl = len3(bx, by, bz);
  bx /= bl; by /= bl; bz /= bl;
  const x = (S.thigh * S.thigh - S.shin * S.shin + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(S.thigh * S.thigh - x * x, 0));
  const knee: V3 = [hip[0] + hx * x + bx * h, hip[1] + hy * x + by * h, hip[2] + hz * x + bz * h];
  return [hip, knee, foot];
}

/** Distance to the creature's 3D shape in local coordinates. */
export function creature3D(kind: Kind, p: V3, ph: number): number {
  const [x, y, z] = p;
  if (kind === Kind.Strider) {
    const S = STRIDER;
    const cy = S.hipY + 0.04 * Math.sin(ph * 2);
    // rounded puck
    const qx = Math.hypot(x, z) - (S.bodyR - S.bodyRound), qy = Math.abs(y - cy) - S.bodyH;
    let d = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - S.bodyRound;
    d = Math.min(d, len3(x, y - cy - 0.15, z) - 0.2);
    d = Math.min(d, capsule(p, [0, cy + 0.2, 0.1], [0, cy + 0.25, 0.75], 0.075));
    for (let i = 0; i < 4; i++) {
      const [hip, knee, foot] = striderLeg(i, ph);
      d = Math.min(d, capsule(p, hip, knee, S.legR), capsule(p, knee, foot, S.legR * 0.8));
    }
    return d;
  }
  if (kind === Kind.Blob) {
    const B = BLOB;
    let s = len3(x, y - B.y, z) - B.r;
    for (let i = 0; i < 5; i++) {
      const a = ph * (0.7 + 0.13 * i) + i * 1.3;
      const ox = Math.cos(a) * 0.5, oy = 0.15 + 0.35 * Math.sin(a * 1.7 + i), oz = Math.sin(a) * 0.5;
      s = smin(s, len3(x - ox, y - B.y - oy, z - oz) - (0.2 + 0.04 * i), B.k);
    }
    const core = len3(x - 0.05 * Math.sin(ph), y - B.y - 0.05, z) - B.coreR;
    return Math.min(s, core);
  }
  // Sentinel
  const T = SENTINEL;
  let d = capsule(p, [0, 0, 0], [0, T.coreY - 0.55, 0], 0.06);
  d = Math.min(d, capsule(p, [0, 0, 0], [0, 0.05, 0], 0.3));
  d = Math.min(d, len3(x, y - T.coreY, z) - T.coreR);
  // rings turn with the sweep: outer about the vertical axis, inner about the outer's diameter
  const qy = y - T.coreY;
  const c = Math.cos(ph * 0.5), s = Math.sin(ph * 0.5);
  const rx = c * x - s * z, rz = s * x + c * z;
  // outer ring: vertical, in the (rx, y) plane; four knobs on it
  d = Math.min(d, torusY(rx, rz, qy, T.ring1, T.ringR));
  const an = Math.atan2(qy, rx), k = Math.PI / 2;
  const am = ((an + k / 2) % k + k) % k - k / 2;
  const rr = Math.hypot(rx, qy);
  d = Math.min(d, len3(rr * Math.cos(am) - T.ring1, rz, rr * Math.sin(am)) - 0.09);
  // inner ring: vertical, perpendicular to the outer, spinning about its own diameter
  const c2 = Math.cos(ph * 1.3), s2 = Math.sin(ph * 1.3);
  const iy = c2 * qy - s2 * rx, ix = s2 * qy + c2 * rx;
  d = Math.min(d, torusY(rz, ix, iy, T.ring2, T.ringR * 0.9));
  return d;
}

/** Local coordinates of world point p in the creature's frame, unscaled; returns the offset along its normal. */
export function creatureLocal(p: Vector4, c: CreatureState, out: V3): number {
  q.copy(p).sub(c.pos);
  const a = q.dot(c.normal);
  q.addScaledVector(c.normal, -a);
  const n = c.normal, f = c.fwd;
  // side = n × f in XZW (components x, z, w)
  const sx = n.z * f.w - n.w * f.z, sz = n.w * f.x - n.x * f.w, sw = n.x * f.z - n.z * f.x;
  out[0] = q.x * sx + q.z * sz + q.w * sw;
  out[1] = q.y;
  out[2] = q.dot(f);
  return a;
}

const lc: V3 = [0, 0, 0];
/** 4D distance to an enemy (its shape, scaled for the death animation, thickened along its normal). */
export function creatureSDF(p: Vector4, c: CreatureState): number {
  const a = creatureLocal(p, c, lc);
  const sc = Math.max(c.scale, 1e-3);
  const d = creature3D(c.shape, [lc[0] / sc, lc[1] / sc, lc[2] / sc], c.phase) * sc;
  return Math.max(d, Math.abs(a) - BODY.thick);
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
