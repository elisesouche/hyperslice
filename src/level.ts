import { Matrix4, Vector3, Vector4 } from 'three';
import { Plane4, planeRotation, v4 } from './math4d';

/**
 * A level is pure data: a list of 4D primitives plus spawn points.
 * The same data feeds the GPU raymarcher and the CPU collision/AI code,
 * so there is exactly one definition of the world.
 */

export enum PrimType {
  /** size.x = radius */
  HyperSphere = 0,
  /** size = half extents (x, y, z, w) */
  HyperBox = 1,
  /** size.x = radius in XZ, size.y = radius in YW — slices look like morphing drums */
  DuoCylinder = 2,
  /** A ball in XZW extruded along Y. size.x = radius, size.y = half height.
   *  In a slice it is a cylinder whose radius depends on your W distance to it. */
  Pillar = 3,
}

export interface Prim {
  type: PrimType;
  pos: Vector4;
  size: Vector4;
  invRot: Matrix4;
  color: Vector3;
}

export type EnemyKind = 'hunter' | 'lurker';

export interface EnemySpawn {
  kind: EnemyKind;
  pos: Vector4;
  /** Normal of the enemy's hyperplane (horizontal, XZW). */
  normal: Vector4;
}

export interface Level {
  prims: Prim[];
  enemies: EnemySpawn[];
  playerPos: Vector4;
  bounds: { x: number; z: number; w: number };
}

function prim(
  type: PrimType,
  pos: Vector4,
  size: Vector4,
  color: [number, number, number],
  rotations: [Plane4, number][] = [],
): Prim {
  const rot = new Matrix4();
  for (const [plane, angle] of rotations) rot.premultiply(planeRotation(plane, angle));
  // Rotations are orthonormal: inverse == transpose.
  return {
    type,
    pos,
    size,
    invRot: rot.clone().transpose(),
    color: new Vector3(...color),
  };
}

function normalXZW(x: number, z: number, w: number): Vector4 {
  return v4(x, 0, z, w).normalize();
}

const WALL: [number, number, number] = [0.86, 0.84, 0.8];
const STONE: [number, number, number] = [0.72, 0.74, 0.78];
const ACCENT: [number, number, number] = [0.95, 0.78, 0.55];
const TEAL: [number, number, number] = [0.5, 0.82, 0.8];

export function buildLevel(): Level {
  const X = 14, Z = 14, W = 6;
  const H = 4; // wall half-height
  const prims: Prim[] = [
    // --- Bounding walls (the W walls are parallel to an untilted slice: you only see them once you tilt) ---
    prim(PrimType.HyperBox, v4(X + 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1), WALL),
    prim(PrimType.HyperBox, v4(-X - 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1), WALL),
    prim(PrimType.HyperBox, v4(0, H, Z + 0.5, 0), v4(X + 1, H, 0.5, W + 1), WALL),
    prim(PrimType.HyperBox, v4(0, H, -Z - 0.5, 0), v4(X + 1, H, 0.5, W + 1), WALL),
    prim(PrimType.HyperBox, v4(0, H, 0, W + 0.5), v4(X + 1, H, Z + 1, 0.5), TEAL),
    prim(PrimType.HyperBox, v4(0, H, 0, -W - 0.5), v4(X + 1, H, Z + 1, 0.5), ACCENT),

    // --- Pillars: hyperspherical cross-section, they swell and vanish as you move in W ---
    prim(PrimType.Pillar, v4(4, 3, 4, -2), v4(0.9, 3, 0, 0), STONE),
    prim(PrimType.Pillar, v4(-5, 3, 3, 2.5), v4(1.1, 3, 0, 0), STONE),
    prim(PrimType.Pillar, v4(6, 3, -5, 0.3), v4(0.8, 3, 0, 0), STONE),
    prim(PrimType.Pillar, v4(-3, 3, -6, -3), v4(1.0, 3, 0, 0), STONE),
    prim(PrimType.Pillar, v4(0, 3, 8, 4), v4(1.2, 3, 0, 0), STONE),

    // --- Cover ---
    // A low wall that spans a band of W.
    prim(PrimType.HyperBox, v4(-6, 0.6, -2, 0), v4(1.6, 0.6, 0.35, 3), ACCENT),
    // A wall rotated in XW: it slides sideways as you move through W.
    prim(PrimType.HyperBox, v4(3, 0.8, -8, 0), v4(2.2, 0.8, 0.4, 1.6), WALL, [['xw', 0.7]]),
    // A crate tilted through Z/W: its section reshapes when you tilt your slice.
    prim(PrimType.HyperBox, v4(9, 0.7, 2, -1), v4(0.8, 0.7, 0.8, 0.8), TEAL, [['zw', 0.6], ['xz', 0.4]]),

    // --- Strange things ---
    // A hypersphere you only meet around w = 3.
    prim(PrimType.HyperSphere, v4(0, 2.4, 0, 3), v4(1.6, 0, 0, 0), ACCENT),
    prim(PrimType.HyperSphere, v4(-8, 1.3, 8, -2), v4(1.3, 0, 0, 0), TEAL),
    // Duocylinder centrepiece.
    prim(PrimType.DuoCylinder, v4(8, 1.4, 8, 0), v4(1.7, 1.3, 0, 0), STONE),
    // A tesseract rotated in two planes involving W, floating.
    prim(PrimType.HyperBox, v4(-8, 2.2, -8, 1), v4(1, 1, 1, 1), WALL, [['xw', 0.5], ['yw', 0.45], ['xz', 0.3]]),
  ];

  const enemies: EnemySpawn[] = [
    // Visible right away: the tutorial enemy, in your slice.
    { kind: 'hunter', pos: v4(1.5, 0, 3, 0), normal: v4(0, 0, 0, 1) },
    // Hidden at different W depths.
    { kind: 'hunter', pos: v4(-8, 0, 4, 2.5), normal: v4(0, 0, 0, 1) },
    { kind: 'lurker', pos: v4(8, 0, 2, -1.5), normal: normalXZW(0.5, 0, 1) },
    { kind: 'lurker', pos: v4(-10, 0, 6, 3.5), normal: normalXZW(0, 0.6, 1) },
    { kind: 'hunter', pos: v4(9, 0, 10, -4), normal: normalXZW(0, 0.7, 1) },
    { kind: 'hunter', pos: v4(-4, 0, 11, -4.5), normal: normalXZW(-0.4, 0, 1) },
  ];

  return {
    prims,
    enemies,
    playerPos: v4(0, 0, -10, 0),
    bounds: { x: X, z: Z, w: W },
  };
}
