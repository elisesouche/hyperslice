import { Matrix4, Vector4 } from 'three';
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
  /** A HyperBox whose XZ cross-section rotates with height and/or with W:
   *  angle = twist[0] * y + twist[1] * w (radians per metre, local frame). */
  TwistBox = 4,
}

export interface Prim {
  type: PrimType;
  pos: Vector4;
  size: Vector4;
  invRot: Matrix4;
  /** TwistBox only: [radians per metre of Y, radians per metre of W]. */
  twist: [number, number];
}

export type EnemyKind = 'strider' | 'blob' | 'sentinel';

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
  rotations: [Plane4, number][] = [],
  twist: [number, number] = [0, 0],
): Prim {
  const rot = new Matrix4();
  for (const [plane, angle] of rotations) rot.premultiply(planeRotation(plane, angle));
  // Rotations are orthonormal: inverse == transpose.
  return {
    type,
    pos,
    size,
    invRot: rot.clone().transpose(),
    twist,
  };
}

function normalXZW(x: number, z: number, w: number): Vector4 {
  return v4(x, 0, z, w).normalize();
}

/** The first arena: every primitive type, all three enemy kinds. */
function buildArena(): Level {
  const X = 14, Z = 14, W = 6;
  const H = 4; // wall half-height
  const prims: Prim[] = [
    // --- Bounding walls (the W walls are parallel to an untilted slice: you only see them once you tilt) ---
    prim(PrimType.HyperBox, v4(X + 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1)),
    prim(PrimType.HyperBox, v4(-X - 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, Z + 0.5, 0), v4(X + 1, H, 0.5, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, -Z - 0.5, 0), v4(X + 1, H, 0.5, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, 0, W + 0.5), v4(X + 1, H, Z + 1, 0.5)),
    prim(PrimType.HyperBox, v4(0, H, 0, -W - 0.5), v4(X + 1, H, Z + 1, 0.5)),

    // --- Pillars: hyperspherical cross-section, they swell and vanish as you move in W ---
    prim(PrimType.Pillar, v4(4, 3, 4, -2), v4(0.9, 3, 0, 0)),
    prim(PrimType.Pillar, v4(-5, 3, 3, 2.5), v4(1.1, 3, 0, 0)),
    prim(PrimType.Pillar, v4(6, 3, -5, 0.3), v4(0.8, 3, 0, 0)),
    prim(PrimType.Pillar, v4(-3, 3, -6, -3), v4(1.0, 3, 0, 0)),
    prim(PrimType.Pillar, v4(0, 3, 8, 4), v4(1.2, 3, 0, 0)),

    // --- Cover ---
    // A low wall that spans a band of W.
    prim(PrimType.HyperBox, v4(-6, 0.6, -2, 0), v4(1.6, 0.6, 0.35, 3)),
    // A wall rotated in XW: it slides sideways as you move through W.
    prim(PrimType.HyperBox, v4(3, 0.8, -8, 0), v4(2.2, 0.8, 0.4, 1.6), [['xw', 0.7]]),
    // A crate tilted through Z/W: its section reshapes when you tilt your slice.
    prim(PrimType.HyperBox, v4(9, 0.7, 2, -1), v4(0.8, 0.7, 0.8, 0.8), [['zw', 0.6], ['xz', 0.4]]),

    // --- Strange things ---
    // A hypersphere you only meet around w = 3.
    prim(PrimType.HyperSphere, v4(0, 2.4, 0, 3), v4(1.6, 0, 0, 0)),
    prim(PrimType.HyperSphere, v4(-8, 1.3, 8, -2), v4(1.3, 0, 0, 0)),
    // Duocylinder centrepiece.
    prim(PrimType.DuoCylinder, v4(8, 1.4, 8, 0), v4(1.7, 1.3, 0, 0)),
    // A tesseract rotated in two planes involving W, floating.
    prim(PrimType.HyperBox, v4(-8, 2.2, -8, 1), v4(1, 1, 1, 1), [['xw', 0.5], ['yw', 0.45], ['xz', 0.3]]),

    // --- Twisted walls, floor to ceiling (CEILING_Y in sdf.ts) ---
    // A ribbon twisting with height, the same in every slice.
    prim(PrimType.TwistBox, v4(-2, 2.5, 4.5, 0), v4(2.4, 2.5, 0.25, W + 1), [], [0.45, 0]),
    // A wall that turns as you move through W: half a turn across the arena.
    prim(PrimType.TwistBox, v4(3.5, 2.5, 6.5, 0), v4(2.5, 2.5, 0.3, W + 1), [], [0, 0.26]),
    // Twisting both ways, only around w = 1.
    prim(PrimType.TwistBox, v4(-9.5, 2.5, -2, 1), v4(2, 2.5, 0.3, 2.5), [], [0.3, 0.45]),
    // A counter-twisted ribbon near the spawn corner, leaning through Z/W as well.
    prim(PrimType.TwistBox, v4(10, 2.5, -9, -1), v4(2.4, 2.5, 0.3, 3), [['zw', 0.35]], [-0.35, 0]),
  ];

  const enemies: EnemySpawn[] = [
    // Visible right away: the tutorial enemy, in your slice.
    { kind: 'strider', pos: v4(1.5, 0, 3, 0), normal: v4(0, 0, 0, 1) },
    // Hidden at different W depths.
    { kind: 'strider', pos: v4(-8, 0, 4, 2.5), normal: v4(0, 0, 0, 1) },
    { kind: 'blob', pos: v4(8, 0, 2, -1.5), normal: normalXZW(0.5, 0, 1) },
    { kind: 'blob', pos: v4(-10, 0, 6, 3.5), normal: normalXZW(0, 0.6, 1) },
    { kind: 'sentinel', pos: v4(9, 0, 10, -4), normal: normalXZW(0, 0.7, 1) },
    { kind: 'strider', pos: v4(-4, 0, 11, -4.5), normal: normalXZW(-0.4, 0, 1) },
  ];

  return {
    prims,
    enemies,
    playerPos: v4(0, 0, -10, 0),
    bounds: { x: X, z: Z, w: W },
  };
}

/**
 * Demo level: one hall along +Z, four beats, each showing one idea. ~30 s of game time.
 *
 *  1. Entry (z < 0): a strider in your slice behind low cover. Shoot it; time only runs when you move.
 *  2. The gate (z = 1): a floor-to-ceiling wall rotated in XW, so its doorway slides sideways as you
 *     move through W. At w = 0 the doorway is a thin slit of light at the right end; ana opens it
 *     toward the middle (centre x = 6.5 - 1.5 w), kata pushes it out of the hall. The geometry tells
 *     you which way to go before you commit.
 *  3. Behind the gate, a sentinel sweeps its slice: read the ring phase, cross when it points away.
 *  4. The far room: a blob (tilt to see its cut, then shoot) by a ribbon that turns with W, and a
 *     strider waiting kata (w = -2.5), visible only as a halo until you get close.
 */
function buildDemo(): Level {
  const X = 6, Z = 18, W = 4;
  const H = 4;
  // Gate: two walls rotated in XW by atan(1.5). An XW rotation keeps the Z thickness and shifts the
  // walls' X edges by -tan(a) per metre of W, so the gap between them (the doorway) slides with W.
  const gateA = Math.atan(1.5);
  const gateC = Math.cos(gateA);
  const doorX = 6.5, doorHalf = 0.8; // doorway centre at w = 0, half width
  const gateHX = 8, gateHW = 30; // long enough in W to cover the hall for every w in bounds
  /** A gate wall whose edge on the doorway side sits at x = `edge` in the w = 0 slice. */
  const gate = (edge: number, side: 1 | -1) =>
    prim(PrimType.HyperBox, v4(edge + (side * gateHX) / gateC, 2.5, 1, 0), v4(gateHX, 2.5, 0.4, gateHW), [
      ['xw', gateA],
    ]);

  const prims: Prim[] = [
    // --- Bounding walls ---
    prim(PrimType.HyperBox, v4(X + 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1)),
    prim(PrimType.HyperBox, v4(-X - 0.5, H, 0, 0), v4(0.5, H, Z + 1, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, Z + 0.5, 0), v4(X + 1, H, 0.5, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, -Z - 0.5, 0), v4(X + 1, H, 0.5, W + 1)),
    prim(PrimType.HyperBox, v4(0, H, 0, W + 0.5), v4(X + 1, H, Z + 1, 0.5)),
    prim(PrimType.HyperBox, v4(0, H, 0, -W - 0.5), v4(X + 1, H, Z + 1, 0.5)),

    // --- Beat 1: low cover, the same in every slice ---
    prim(PrimType.HyperBox, v4(-2.5, 0.6, -9, 0), v4(1.5, 0.6, 0.35, W + 1)),
    prim(PrimType.HyperBox, v4(3, 0.6, -7, 0), v4(1.2, 0.6, 0.35, W + 1)),

    // --- Beat 2: the sliding gate (left wall ends at the doorway, right wall starts after it) ---
    gate(doorX - doorHalf, -1),
    gate(doorX + doorHalf, 1),

    // --- Beats 3-4: cover behind the gate ---
    // A pillar centred ana: it swells as you come through the doorway, cover from the sentinel.
    prim(PrimType.Pillar, v4(1, 3, 4.5, 2.5), v4(1.1, 3, 0, 0)),
    // A ribbon that turns with W: where it shields you depends on your W.
    prim(PrimType.TwistBox, v4(0, 2.5, 10, 0), v4(2.6, 2.5, 0.3, W + 1), [], [0, 0.4]),
    // The hidden strider's cover, only present around w = -2.5.
    prim(PrimType.Pillar, v4(3, 3, 14, -2.5), v4(1.0, 3, 0, 0)),
  ];

  const enemies: EnemySpawn[] = [
    // Beat 1: in your slice, straight ahead.
    { kind: 'strider', pos: v4(1, 0, -3, 0), normal: v4(0, 0, 0, 1) },
    // Beat 3: in the doorway's W band, off to the left.
    { kind: 'sentinel', pos: v4(-3, 0, 7, 2), normal: normalXZW(0.6, 0, 1) },
    // Beat 4: blob guarding the ribbon, starting tilted away so its cut is readable at first.
    { kind: 'blob', pos: v4(-3, 0, 13, 2.5), normal: normalXZW(0.5, 0, 1) },
    // Beat 4: hidden kata behind the far pillar.
    { kind: 'strider', pos: v4(3.5, 0, 16, -2.5), normal: v4(0, 0, 0, 1) },
  ];

  return {
    prims,
    enemies,
    playerPos: v4(0, 0, -16, 0),
    bounds: { x: X, z: Z, w: W },
  };
}

export interface LevelEntry {
  name: string;
  build: () => Level;
}

/**
 * Every level, in play order (clearing one moves on to the next). Picked from the menu (Esc).
 * Levels 3-5 are placeholders (the arena) until real level design lands (TODO.md).
 */
export const LEVELS: LevelEntry[] = [
  { name: 'demo', build: buildDemo },
  { name: 'arena', build: buildArena },
  { name: 'level 3', build: buildArena },
  { name: 'level 4', build: buildArena },
  { name: 'level 5', build: buildArena },
];
