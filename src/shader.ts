import { DITHER_GLSL } from './post';
import { BLOB, BODY, BULLET_R, BULLET_TRAIL, CEILING_Y, CREATURE, SENTINEL, STRIDER } from './sdf';

/*
 * The renderer works in *slice coordinates*: a 3D point x = (right, up, forward)
 * relative to the player's eye, inside the player's hyperplane. Every point the
 * raymarcher ever evaluates lies in that hyperplane, so each frame the CPU turns
 * every 4D primitive into an affine map  q(x) = A·x + q0  into the primitive's
 * local 4D frame. The GPU then only does cheap 3D work.
 *
 * Uniform budget. The default uniform block only gets 224 vectors (the WebGL2 minimum, which
 * hardened Firefox enforces), so it holds just the camera, scalars and bullet trails. The
 * per-object arrays live in the uniform block `Scene` (a UBO, filled from a three.js
 * UniformsGroup in render.ts). UBOs have their own, much larger limit: WebGL2 guarantees
 * blocks of at least 16 KB = 1024 vec4. Both budgets are checked at startup.
 */
export const MAX_PRIMS = 48;
export const MAX_ENEMIES = 12;
export const MAX_BULLETS = 32;
const SCALAR_UNIFORMS = 10;
// Default block: scalars + bullet trails packed four to a uvec4 (8 bits per component; kept out
// of the UBO because three.js writes UBOs through a Float32Array, which would mangle the bits).
export const DEFAULT_UNIFORM_VECTORS = SCALAR_UNIFORMS + MAX_BULLETS / 4;
export const DEFAULT_UNIFORM_LIMIT = 224;
// Scene block: 8 vec4 per primitive, 4 per enemy, 1 per bullet.
export const SCENE_BLOCK_VECTORS = MAX_PRIMS * 8 + MAX_ENEMIES * 4 + MAX_BULLETS;
export const SCENE_BLOCK_LIMIT = 1024;

const f = (x: number) => x.toFixed(4);

export const vertexShader = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const fragmentShader = /* glsl */ `
#define MAX_PRIMS ${MAX_PRIMS}
#define MAX_ENEMIES ${MAX_ENEMIES}
#define MAX_BULLETS ${MAX_BULLETS}

uniform vec2 uRes;
uniform vec2 uJitter;   // sub-pixel offset for progressive supersampling
uniform vec4 uMisc;    // x: game time, y: frozen-time amount, z: death fade (packed: uniform slots are vec4s)
#define uTime uMisc.x
#define uSlow uMisc.y
#define uDeath uMisc.z
uniform vec4 uCamPos;   // eye, 4D world space
uniform vec4 uSliceR;   // slice basis in 4D (up is always world Y)
uniform vec4 uSliceF;
uniform vec4 uSliceN;   // slice normal
uniform vec3 uCamF3;    // camera axes in slice coordinates (includes pitch)
uniform vec3 uCamU3;
uniform ivec4 uCounts; // x: primitives, y: enemies, z: bullets
#define uPrimCount uCounts.x
#define uEnemyCount uCounts.y
#define uBulletCount uCounts.z
// A zero the compiler cannot constant-fold: loops starting at it are not unrolled (keeps code small).
#define ZERO min(uCounts.x, 0)

// Per-object data (a UBO; member order must match the UniformsGroup in render.ts).
layout(std140) uniform Scene {
  // Primitive i in slice coordinates: q = A0*x.x + A1*x.y + A2*x.z + Q0. A3 is the slice normal
  // in its frame (q moves by A3 per unit off our slice in W): only used for 4D normals.
  vec4 uPrimA0[MAX_PRIMS];
  vec4 uPrimA1[MAX_PRIMS];
  vec4 uPrimA2[MAX_PRIMS];
  vec4 uPrimA3[MAX_PRIMS];
  vec4 uPrimQ0[MAX_PRIMS];
  vec4 uPrimSize[MAX_PRIMS];
  vec4 uPrimParam[MAX_PRIMS]; // TwistBox: x = twist per Y, y = twist per W, z = Lipschitz scale; w = type
  vec4 uPrimBound[MAX_PRIMS]; // bounding sphere in slice coords: xyz centre, w radius
  // Enemies stay in 4D world space (few of them, their own hyperplanes).
  vec4 uEnemyPos[MAX_ENEMIES];
  vec4 uEnemyNormal[MAX_ENEMIES];
  vec4 uEnemyState[MAX_ENEMIES]; // x: hit flash, y: scale, z: sees player, w: kind (Kind in sdf.ts)
  vec4 uEnemyFwd[MAX_ENEMIES];   // xzw: facing inside its hyperplane, y: animation phase
  // Bullets: xyz = slice coords, w = offset from our slice (sign: >= 0 player, < 0 enemy)
  vec4 uBullet[MAX_BULLETS];
};

// Trail of bullet i: byte i % 4 of element i / 4 holds, per component (slice xyz, offset), the 4D
// vector from the head back to where the bullet was BULLET_TRAIL.time ago, as snorm8 of TRAIL_MAX.
uniform uvec4 uBulletTrail[MAX_BULLETS / 4];

const float THICK = ${f(BODY.thick)};
const float BULLET_R = ${f(BULLET_R)};
const float TRAIL_MAX = ${f(BULLET_TRAIL.maxLen)};
const float TRAIL_R = ${f(BULLET_TRAIL.radius)};
const float CEILING_Y = ${f(CEILING_Y)};
// Creature shapes (STRIDER / BLOB / SENTINEL / CREATURE in sdf.ts)
const float ST_HIP_Y = ${f(STRIDER.hipY)};
const float ST_HIP_R = ${f(STRIDER.hipR)};
const float ST_FOOT_R = ${f(STRIDER.footR)};
const float ST_STRIDE = ${f(STRIDER.stride)};
const float ST_LIFT = ${f(STRIDER.lift)};
const float ST_THIGH = ${f(STRIDER.thigh)};
const float ST_SHIN = ${f(STRIDER.shin)};
const float ST_BODY_R = ${f(STRIDER.bodyR)};
const float ST_BODY_H = ${f(STRIDER.bodyH)};
const float ST_ROUND = ${f(STRIDER.bodyRound)};
const float ST_LEG_R = ${f(STRIDER.legR)};
const float BL_Y = ${f(BLOB.y)};
const float BL_R = ${f(BLOB.r)};
const float BL_CORE_R = ${f(BLOB.coreR)};
const float BL_K = ${f(BLOB.k)};
const float SE_CORE_Y = ${f(SENTINEL.coreY)};
const float SE_CORE_R = ${f(SENTINEL.coreR)};
const float SE_RING1 = ${f(SENTINEL.ring1)};
const float SE_RING2 = ${f(SENTINEL.ring2)};
const float SE_RING_R = ${f(SENTINEL.ringR)};
const vec2 CREATURE_BOUND[3] = vec2[3](${CREATURE.map((c) => `vec2(${f(c.bound[0])}, ${f(c.bound[1])})`).join(', ')});
const float CREATURE_RIM[3] = float[3](${CREATURE.map((c) => f(c.rim)).join(', ')});
const vec3 CREATURE_GLOW[3] = vec3[3](${CREATURE.map((c) => `vec3(${c.glow.map(f).join(', ')})`).join(', ')});
const vec4 UP = vec4(0.0, 1.0, 0.0, 0.0);

const int ID_FLOOR = 0;
const int ID_CEILING = 99; // still < ID_ENEMY: counts as terrain
const int ID_ENEMY = 100;
const int ID_BULLET = 200;

vec4 toWorld(vec3 x) {
  return uCamPos + uSliceR * x.x + UP * x.y + uSliceF * x.z;
}

${DITHER_GLSL}
// Absolute-W colour ramp ("where am I in W"): terrain and sky are tinted by it.
// Grey at w = 0, green going kata, amber going ana, stronger with distance (half at |w| = 1, ~95% at 4).
// Deliberately not pink/blue: those mean ana/kata *relative to you* (glows, cut faces).
// A smooth gradient, not cel bands: a tilted slice shows up as a colour gradient across the floor.
// The ramp has no crease anywhere (a = w² / (w² + 1): flat at w = 0, no clamp); the old pow / clamp
// ramp had creases at w = 0 and |w| = 4 that read as lines. The W fed to it must be exact too
// (see the terrain shading in main), or it shows contour stripes.
const vec3 W_KATA_TINT = vec3(0.25, 1.25, 0.45);
const vec3 W_ANA_TINT = vec3(1.45, 0.75, 0.12);
vec3 wHue(float w) {
  float a = w * w / (w * w + 1.0);
  return mix(vec3(0.9), w < 0.0 ? W_KATA_TINT : W_ANA_TINT, a);
}
const vec3 ANA = vec3(1.0, 0.35, 0.65);   // +W side
const vec3 KATA = vec3(0.25, 0.75, 1.0);  // -W side

// Primitive i at slice point x, moved w off our slice along its normal (w = 0: in the slice).
float primSDF(int i, vec3 x, float w) {
  vec4 q = uPrimA0[i] * x.x + uPrimA1[i] * x.y + uPrimA2[i] * x.z + uPrimA3[i] * w + uPrimQ0[i];
  vec4 s = uPrimSize[i];
  vec4 prm = uPrimParam[i];
  int t = int(prm.w + 0.5);
  if (t == 0) return length(q) - s.x;
  if (t == 4) {
    float a = prm.x * q.y + prm.y * q.w;
    float c = cos(a), sn = sin(a);
    q.xz = vec2(c * q.x - sn * q.z, sn * q.x + c * q.z);
    vec4 d = abs(q) - s;
    return (length(max(d, 0.0)) + min(max(max(d.x, d.y), max(d.z, d.w)), 0.0)) * prm.z;
  }
  if (t == 1) {
    vec4 d = abs(q) - s;
    return length(max(d, 0.0)) + min(max(max(d.x, d.y), max(d.z, d.w)), 0.0);
  }
  vec2 d;
  if (t == 2) d = vec2(length(q.xz) - s.x, length(q.yw) - s.y);
  else d = vec2(length(q.xzw) - s.x, abs(q.y) - s.y);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

// --- Per-ray culling ---
// Before marching, a ray tests every object's bounding ball once and keeps a bit mask of the ones
// it comes near; the march skips the rest. A ball the ray (t in 0..tmax) never comes within
// r + slack * (t + r) of cannot be hit and, with slack = a few pixels per unit of distance, cannot
// come close enough to draw an outline either.
bool hasBit(uvec2 m, int i) { return (((i < 32 ? m.x : m.y) >> (i & 31)) & 1u) != 0u; }
uvec2 primMask(vec3 ro, vec3 rd, float slack, float tmax) {
  uvec2 m = uvec2(0u);
  for (int i = 0; i < MAX_PRIMS; i++) {
    if (i >= uPrimCount) break;
    vec4 bs = uPrimBound[i];
    vec3 oc = bs.xyz - ro;
    float tc = clamp(dot(oc, rd), 0.0, tmax);
    float rr = bs.w + slack * (tc + bs.w);
    vec3 off = oc - rd * tc;
    if (dot(off, off) >= rr * rr) continue;
    if (i < 32) m.x |= 1u << i; else m.y |= 1u << (i - 32);
  }
  return m;
}
// Bullets have no outlines: only hits count.
uint bulletMask(vec3 rd) {
  uint m = 0u;
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    vec4 b = uBullet[i];
    vec3 off = b.xyz - rd * max(dot(b.xyz, rd), 0.0);
    float rr = BULLET_R + 0.01;
    if (dot(off, off) + b.w * b.w < rr * rr) m |= 1u << i;
  }
  return m;
}

float mapWorld(vec3 x, out int id, uvec2 mask) {
  float d = uCamPos.y + x.y; // floor at world y = 0
  id = ID_FLOOR;
  float dc = CEILING_Y - uCamPos.y - x.y;
  if (dc < d) { d = dc; id = ID_CEILING; }
  for (int i = 0; i < MAX_PRIMS; i++) {
    if (i >= uPrimCount) break;
    if (!hasBit(mask, i)) continue;
    // The true distance is never less than the distance to the bounding sphere,
    // so if that alone cannot beat the current best, skip the full evaluation.
    vec4 bs = uPrimBound[i];
    if (length(x - bs.xyz) - bs.w >= d) continue;
    float di = primSDF(i, x, 0.0);
    if (di < d) { d = di; id = i + 1; }
  }
  return d;
}

// --- Creatures: GLSL copy of creature3D / creatureLocal in sdf.ts (keep in sync) ---
// Local coordinates c = (side, up, forward) inside the enemy's hyperplane.
float sdCapsule3(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
float torusY(vec3 p, float R, float r) { return length(vec2(length(p.xz) - R, p.y)) - r; }

void striderLeg(int i, float ph, out vec3 hip, out vec3 knee, out vec3 foot) {
  float bob = 0.04 * sin(ph * 2.0);
  float a = 0.785398 + float(i) * 1.570796;
  vec2 dir = vec2(cos(a), sin(a));
  float lph = ph + ((i & 1) == 0 ? 0.0 : 3.141593);
  hip = vec3(dir.x * ST_HIP_R, ST_HIP_Y + bob - 0.02, dir.y * ST_HIP_R);
  foot = vec3(dir.x * ST_FOOT_R, ST_LIFT * max(0.0, cos(lph)), dir.y * ST_FOOT_R + ST_STRIDE * sin(lph));
  vec3 hf = foot - hip;
  float hl = length(hf);
  float D = min(hl, ST_THIGH + ST_SHIN - 0.001);
  vec3 fw = hf / hl;
  vec3 bend = vec3(dir.x * 0.6, 0.8, dir.y * 0.6);
  bend = normalize(bend - dot(bend, fw) * fw);
  float x = (ST_THIGH * ST_THIGH - ST_SHIN * ST_SHIN + D * D) / (2.0 * D);
  float h = sqrt(max(ST_THIGH * ST_THIGH - x * x, 0.0));
  knee = hip + fw * x + bend * h;
}

// x: distance, y: material (1 = the orange part)
vec2 creature3D(int kind, vec3 p, float ph) {
  if (kind == 0) { // strider
    float cy = ST_HIP_Y + 0.04 * sin(ph * 2.0);
    vec2 q = vec2(length(p.xz) - (ST_BODY_R - ST_ROUND), abs(p.y - cy) - ST_BODY_H);
    float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - ST_ROUND;
    d = min(d, length(p - vec3(0.0, cy + 0.15, 0.0)) - 0.2);
    float turret = sdCapsule3(p, vec3(0.0, cy + 0.2, 0.1), vec3(0.0, cy + 0.25, 0.75), 0.075);
    for (int i = ZERO; i < 4; i++) {
      vec3 hip, knee, foot;
      striderLeg(i, ph, hip, knee, foot);
      d = min(d, min(sdCapsule3(p, hip, knee, ST_LEG_R), sdCapsule3(p, knee, foot, ST_LEG_R * 0.8)));
    }
    return turret < d ? vec2(turret, 1.0) : vec2(d, 0.0);
  }
  if (kind == 1) { // blob
    vec3 c = p - vec3(0.0, BL_Y, 0.0);
    float s = length(c) - BL_R;
    for (int i = 0; i < 5; i++) {
      float fi = float(i);
      float a = ph * (0.7 + 0.13 * fi) + fi * 1.3;
      vec3 o = vec3(cos(a) * 0.5, 0.15 + 0.35 * sin(a * 1.7 + fi), sin(a) * 0.5);
      s = smin(s, length(c - o) - (0.2 + 0.04 * fi), BL_K);
    }
    float core = length(c - vec3(0.05 * sin(ph), 0.05, 0.0)) - BL_CORE_R;
    // The core sits inside the shell: only a cut (the slab face) can show it.
    return vec2(min(s, core), core < 0.0 ? 1.0 : 0.0);
  }
  // sentinel
  float d = sdCapsule3(p, vec3(0.0), vec3(0.0, SE_CORE_Y - 0.55, 0.0), 0.06);
  d = min(d, sdCapsule3(p, vec3(0.0), vec3(0.0, 0.05, 0.0), 0.3));
  float core = length(p - vec3(0.0, SE_CORE_Y, 0.0)) - SE_CORE_R;
  float qy = p.y - SE_CORE_Y;
  float c = cos(ph * 0.5), s = sin(ph * 0.5);
  float rx = c * p.x - s * p.z, rz = s * p.x + c * p.z;
  d = min(d, torusY(vec3(rx, rz, qy), SE_RING1, SE_RING_R));
  float an = atan(qy, rx), k = 1.570796;
  float am = mod(an + k * 0.5, k) - k * 0.5;
  float rr = length(vec2(rx, qy));
  d = min(d, length(vec3(rr * cos(am) - SE_RING1, rz, rr * sin(am))) - 0.09);
  float c2 = cos(ph * 1.3), s2 = sin(ph * 1.3);
  float iy = c2 * qy - s2 * rx, ix = s2 * qy + c2 * rx;
  d = min(d, torusY(vec3(rz, ix, iy), SE_RING2, SE_RING_R * 0.9));
  return core < d ? vec2(core, 1.0) : vec2(d, 0.0);
}

int enemyKind(int i) { return int(uEnemyState[i].w + 0.5); }

// Enemy i at world point p: x = distance to its 3D shape (scaled), y = distance to its slab,
// z = material.
vec3 enemyEval(vec4 p, int i) {
  vec4 q = p - uEnemyPos[i];
  vec4 n = uEnemyNormal[i];
  vec4 f = vec4(uEnemyFwd[i].x, 0.0, uEnemyFwd[i].zw);
  float sc = uEnemyState[i].y;
  float a = dot(q, n);
  vec4 qp = q - a * n;
  vec3 side = cross(n.xzw, f.xzw); // n x f in XZW
  vec3 c = vec3(dot(qp.xzw, side), qp.y, dot(qp, f));
  vec2 b = creature3D(enemyKind(i), c / sc, uEnemyFwd[i].y);
  return vec3(b.x * sc, abs(a) - THICK, b.y);
}

// Lower bound on the distance to enemy i: a 4D ball around its whole shape.
float enemyBound(vec4 p, int i) {
  vec2 b = CREATURE_BOUND[enemyKind(i)];
  return length(p - uEnemyPos[i] - UP * b.x) - (b.y + THICK) * uEnemyState[i].y;
}

vec2 enemyParts(vec4 p, int i) { return enemyEval(p, i).xy; }

// Per-ray culling of enemies (see primMask): the ray toWorld(ro + rd t) in 4D against the
// enemyBound ball.
uint enemyMask(vec3 ro, vec3 rd, float slack, float tmax) {
  vec4 o = toWorld(ro), d = uSliceR * rd.x + UP * rd.y + uSliceF * rd.z;
  uint m = 0u;
  for (int i = 0; i < MAX_ENEMIES; i++) {
    if (i >= uEnemyCount) break;
    vec2 b = CREATURE_BOUND[enemyKind(i)];
    vec4 oc = uEnemyPos[i] + UP * b.x - o;
    float r = (b.y + THICK) * uEnemyState[i].y;
    float tc = clamp(dot(oc, d), 0.0, tmax);
    float rr = r + slack * (tc + r);
    vec4 off = oc - d * tc;
    if (dot(off, off) < rr * rr) m |= 1u << i;
  }
  return m;
}

// Nearest enemy closer than dmax (else returns dmax, id = -1). Passing the terrain distance as
// dmax lets the bounding balls skip creatures that cannot be the nearest surface.
float mapEnemies(vec4 p, float dmax, out int id, uint mask) {
  float d = dmax;
  id = -1;
  if (mask == 0u) return d;
  for (int i = 0; i < MAX_ENEMIES; i++) {
    if (i >= uEnemyCount) break;
    if (((mask >> i) & 1u) == 0u) continue;
    if (enemyBound(p, i) >= d) continue;
    vec2 e = enemyParts(p, i);
    float di = max(e.x, e.y);
    if (di < d) { d = di; id = i; }
  }
  return d;
}

float mapBullets(vec3 x, out int id, uint mask) {
  float d = 1e9;
  id = -1;
  if (mask == 0u) return d;
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    if (((mask >> i) & 1u) == 0u) continue;
    vec4 b = uBullet[i];
    float di = length(vec4(x - b.xyz, b.w)) - BULLET_R;
    if (di < d) { d = di; id = i; }
  }
  return d;
}

bool bulletIsPlayers(int i) { return uBullet[i].w >= 0.0; }

// Distance to one surface, by the id the march uses, at slice point x moved w off our slice
// (w is only nonzero for 4D normals). Floor and ceiling do not depend on W; bullets ignore it
// (they are flat colour, and uBullet only keeps |offset|).
float surfaceSDF(int sid, vec3 x, float w) {
  if (sid == ID_FLOOR) return uCamPos.y + x.y;
  if (sid == ID_CEILING) return CEILING_Y - uCamPos.y - x.y;
  if (sid >= ID_BULLET) {
    vec4 b = uBullet[sid - ID_BULLET];
    return length(vec4(x - b.xyz, b.w)) - BULLET_R;
  }
  if (sid >= ID_ENEMY) {
    vec2 e = enemyParts(toWorld(x) + uSliceN * w, sid - ID_ENEMY);
    return max(e.x, e.y);
  }
  return primSDF(sid - 1, x, w);
}
float surfaceSDF(int sid, vec3 x) { return surfaceSDF(sid, x, 0.0); }

// Closest approach of the 4D segments o + s * os and a + u * ab (s, u in 0..1), after Ericson,
// Real-Time Collision Detection 5.1.9. Returns (distance, s, u). ab may be zero (a point).
vec3 segmentApproach(vec4 o, vec4 os, vec4 a, vec4 ab) {
  vec4 r = o - a;
  float aa = dot(os, os), e = dot(ab, ab), f = dot(ab, r);
  float c = dot(os, r), b = dot(os, ab);
  float s, u;
  if (e < 1e-8) {
    u = 0.0; s = clamp(-c / aa, 0.0, 1.0);
  } else {
    float denom = aa * e - b * b;
    s = denom > 1e-6 ? clamp((b * f - c * e) / denom, 0.0, 1.0) : 0.0;
    u = (b * s + f) / e;
    if (u < 0.0) { u = 0.0; s = clamp(-c / aa, 0.0, 1.0); }
    else if (u > 1.0) { u = 1.0; s = clamp((b - c) / aa, 0.0, 1.0); }
  }
  return vec3(length(o + os * s - (a + ab * u)), s, u);
}

// Distance between the camera ray segment uCamPos + s * rayEnd (s in 0..1) and the 4D segment a + u * ab.
float raySegmentDistance(vec4 rayEnd, vec4 a, vec4 ab) {
  return segmentApproach(uCamPos, rayEnd, a, ab).x;
}

// Bullet i's trail as a vector from its head, in the same coordinates as uBullet (slice xyz,
// offset from our slice measured on the side of |uBullet.w|). Unpacks four snorm8 bytes.
vec4 bulletTrail(int i) {
  uint v = uBulletTrail[i >> 2][i & 3];
  vec4 q = vec4((uvec4(v) >> uvec4(0u, 8u, 16u, 24u)) & 0xffu);
  q -= 256.0 * step(127.5, q);
  return q * (TRAIL_MAX / 127.0);
}

// 4D normal of the surface that was hit, in slice coordinates (xyz: right / up / forward, w: along
// the slice normal). xyz is a tetrahedral gradient inside the slice (the whole scene only differs
// within h of a crease), w a central difference off it: 6 distance evaluations. Where a surface is
// tilted in W relative to our slice its xyz part is shorter than 1, so the headlamp (which shines
// within the slice) lights it less: turning in W changes the shading. Written as a loop starting at
// ZERO (which the compiler can't fold) so surfaceSDF() — creatures included — is emitted once.
vec4 calcNormal4(int sid, vec3 x) {
  const float h = 0.002;
  vec4 n = vec4(0.0);
  for (int i = ZERO; i < 6; i++) {
    // The tetrahedron sums to 4h * gradient, the W pair to 2h * gradient.w: hence the 2.
    vec4 e = i < 4
      ? vec4(2.0 * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.0, 0.0)
      : vec4(0.0, 0.0, 0.0, i == 4 ? 1.0 : -1.0);
    n += e * ((i < 4 ? 1.0 : 2.0) * surfaceSDF(sid, x + e.xyz * h, e.w * h));
  }
  return normalize(n);
}

// A 4D world vector in slice coordinates (xyz in the slice, w along its normal).
vec4 toSlice(vec4 v) { return vec4(dot(v, uSliceR), v.y, dot(v, uSliceF), dot(v, uSliceN)); }

// --- Cel palette (linear RGB; gamma is applied at the end) ---
// Terrain is near-black in two flat bands (tinted by W), enemies are white in two, the sky is flat grey.
// Terrain had a third, darker band; with the W tint its thin ring around every shadow read as banding.
const vec3 SKY = vec3(0.42, 0.42, 0.44);
const vec3 FOG = vec3(0.018, 0.018, 0.022);   // distance fog: keeps far terrain dark
const vec3 TERRAIN_SHADE = vec3(0.0045, 0.0045, 0.0055); // light enough for the W tint to read in shade
const vec3 TERRAIN_LIT = vec3(0.011, 0.011, 0.013);
const vec3 TERRAIN_EDGE = vec3(0.09, 0.09, 0.10);   // silhouette/crease lines on terrain
const float TERRAIN_TINT = 0.85;      // how much of wHue goes into terrain (0 = grey)
const float TERRAIN_TINT_GAIN = 2.2;  // brightens tinted terrain so the hue reads on near-black
const vec3 ENEMY_LIT = vec3(1.0);
const vec3 ENEMY_SHADOW = vec3(0.70, 0.70, 0.73);
const vec3 INK = vec3(0.0);                          // outlines around enemies
const vec3 PLAYER_BULLET = vec3(0.55, 1.0, 1.0);
const vec3 ENEMY_BULLET = vec3(1.0, 0.45, 0.08);

// Light quantised into two flat bands, with a narrow blend at the step so the band
// boundaries come out antialiased instead of stair-stepped.
vec3 bands2(float l, vec3 lo, vec3 hi) { return mix(lo, hi, smoothstep(0.42, 0.48, l)); }

// --- Lights. No sun: a headlamp at the eye, and every creature and bullet is a point light. ---
// The headlamp is cel shaded (two bands, like before). Creature and bullet light is smooth and
// added on top, like the glows: creatures light what is around them in their side's colour (pink
// ana / blue kata, relative to us) from wherever they are in 4D, so with the 4D normal a wall
// lights up from the W side a creature is on. No shadows, on purpose: light reaching through walls
// and from beside our slice says "something is there", and it saves a shadow march per pixel.
const float LAMP_RANGE = 9.0;        // headlamp falls to half at this distance
const float CREATURE_LIGHT = 0.22;   // creature light at its centre (linear RGB, added)
const float CREATURE_REACH = 1.6;    // falls to half at this 4D distance
const float BULLET_LIGHT = 0.3;
const float BULLET_REACH = 1.0;

// Coloured light at world point p (slice point x) with 4D normal n4 from every creature but
// self, and from every bullet. uBullet keeps only |offset| from our slice, so bullet light comes
// from the bullet's direction within the slice; its 4D distance still sets how bright it is.
vec3 pointLights(vec4 p, vec3 x, vec4 n4, int self) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < MAX_ENEMIES; i++) {
    if (i >= uEnemyCount) break;
    if (i == self) continue;
    float sc = uEnemyState[i].y;
    vec3 gs = CREATURE_GLOW[enemyKind(i)];
    vec4 d = toSlice(uEnemyPos[i] + UP * (0.5 * (gs.x + gs.y) * sc) - p);
    float r2 = dot(d, d);
    float dif = max(dot(n4, d) * inversesqrt(max(r2, 1e-6)), 0.0);
    float side = dot(uEnemyPos[i] - uCamPos, uSliceN);
    acc += (side >= 0.0 ? ANA : KATA) * (CREATURE_LIGHT * sc * dif / (1.0 + r2 / (CREATURE_REACH * CREATURE_REACH)));
  }
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    vec4 b = uBullet[i];
    vec3 d = b.xyz - x;
    float d2 = dot(d, d);
    float dif = max(dot(n4.xyz, d) * inversesqrt(max(d2, 1e-6)), 0.0);
    vec3 bc = bulletIsPlayers(i) ? PLAYER_BULLET : ENEMY_BULLET;
    acc += bc * (BULLET_LIGHT * dif / (1.0 + (d2 + b.w * b.w) / (BULLET_REACH * BULLET_REACH)));
  }
  return acc;
}

vec3 sky(vec3 rd) {
  // Flat, with a faint tint from the absolute W coordinate as a "where am I in W" cue.
  return mix(SKY, SKY * wHue(uCamPos.w) * 1.4, 0.15);
}

void main() {
  vec2 uv = ((gl_FragCoord.xy + uJitter) * 2.0 - uRes) / uRes.y;
  vec3 rd = normalize(uCamF3 * 1.5 + vec3(1.0, 0.0, 0.0) * uv.x + uCamU3 * uv.y);
  float px = 2.0 / (1.5 * uRes.y); // angular size of a pixel: one pixel at distance t is px * t

  float t = 0.0;
  int id = -1;
  bool hit = false;
  // Outlines: a "run" is a stretch of the march that stays within 2 px of one surface.
  // A run the ray leaves again (or that switches to another surface) passed a silhouette;
  // its closest approach in pixels gives an antialiased line. The run still going when the
  // ray hits is just the approach to the surface it hits, so it does not count.
  bool inRun = false; int runId = -1; float runMin = 1e9;
  float edgePx = 1e9; int edgeId = -1; int contactId = -2;
  bool lastNear = false;
  // Only what the ray comes near (3 px of slack for outlines): most of the scene drops out per pixel.
  uvec2 pmask = primMask(vec3(0.0), rd, 3.0 * px, 90.0);
  uint emask = enemyMask(vec3(0.0), rd, 3.0 * px, 90.0);
  uint bmask = bulletMask(rd);

  for (int s = 0; s < 110; s++) {
    vec3 x = rd * t;
    int wid; int eid; int bid;
    float dw = mapWorld(x, wid, pmask);
    float de = mapEnemies(toWorld(x), dw, eid, emask);
    float db = mapBullets(x, bid, bmask);
    float ds = dw; int sid = wid;
    if (de < ds) { ds = de; sid = ID_ENEMY + eid; }
    float r = ds / (px * max(t, 0.05));
    bool near = r < 2.0;
    lastNear = near;
    if (inRun && (!near || sid != runId)) {
      // Switching surface while still grazing = a contact (where two surfaces meet).
      // Its sampled minimum is noisy (dashed lines), so it is measured exactly at the hit.
      if (near) contactId = runId;
      else if (runMin < edgePx) { edgePx = runMin; edgeId = runId; }
      inRun = false;
    }
    if (near) {
      if (!inRun) { inRun = true; runId = sid; runMin = r; }
      runMin = min(runMin, r);
    }
    float d = ds; id = sid;
    if (db < d) { d = db; id = ID_BULLET + bid; }
    if (d < 0.0008 * t + 0.0008) { hit = true; break; }
    t += d * (near ? 0.6 : 0.92); // finer steps while grazing, to find the closest approach
    if (t > 90.0) break;
  }
  // Out of steps while still within 2 px of a surface: at shallow angles the march converges
  // slowly (each step only gets ~0.6 sin(angle) closer) and can run out before the hit threshold.
  // That is a hit, not a silhouette: otherwise the unfinished run below fills the whole
  // grazing area with edge colour.
  if (!hit && lastNear && t <= 90.0) hit = true;
  if (!hit) {
    id = -1;
    if (inRun && runMin < edgePx) { edgePx = runMin; edgeId = runId; }
  } else if (contactId != -2 && contactId != id) {
    float rc = surfaceSDF(contactId, rd * t) / (px * t);
    if (rc < edgePx) { edgePx = rc; edgeId = contactId; }
  }

  vec3 col = sky(rd);
  bool isEnemy = hit && id >= ID_ENEMY && id < ID_BULLET;
  bool isTerrain = hit && id < ID_ENEMY;
  float fog = hit ? 1.0 - exp(-0.0002 * t * t) : 1.0;
  float inner = 0.0; // inner half of an enemy's outline (rim), see below
  vec3 wTint = vec3(1.0); // terrain W tint at the hit, also applied to its edge lines

  if (hit) {
    vec3 x = rd * t;
    vec4 p = toWorld(x);
    vec4 n4 = calcNormal4(id, x);
    vec3 n = normalize(n4.xyz + vec3(0.0, 1e-6, 0.0)); // in-slice normal: outlines, W projection
    // Headlamp: shines from the eye within our slice, so only the in-slice part of the 4D normal
    // counts (surfaces tilted in W come out darker).
    float lamp = max(dot(n4.xyz, -rd), 0.0);
    // Ignores the light of the creature that was hit (it does not light itself).
    vec3 pl = id < ID_BULLET ? pointLights(p, x, n4, isEnemy ? id - ID_ENEMY : -1) : vec3(0.0);

    if (isTerrain) {
      // Tinted by the world W of the point: the colour tells where in W a surface is.
      // W is read on the surface itself: the march stops short of it by up to 2 px (much further
      // along the ray at grazing angles, where it can run out of steps), by an amount that jumps
      // with the step count, so the raw hit point gave the gradient contour stripes.
      // One projection step along the normal lands on the surface (exact for planes and boxes).
      float wSurf = toWorld(x - n * surfaceSDF(id, x)).w;
      wTint = mix(vec3(1.0), wHue(wSurf), TERRAIN_TINT) * TERRAIN_TINT_GAIN;
      float l = lamp / (1.0 + t * t / (LAMP_RANGE * LAMP_RANGE));
      col = bands2(l, TERRAIN_SHADE, TERRAIN_LIT) * wTint + pl;
    } else if (id >= ID_BULLET) {
      col = bulletIsPlayers(id - ID_BULLET) ? PLAYER_BULLET : ENEMY_BULLET;
    } else {
      int ei = id - ID_ENEMY;
      vec3 e = enemyEval(p, ei);
      bool payload = e.z > 0.5; // the orange part: what it fires with
      // No distance falloff on creatures: they stay white (readable) at any range.
      col = payload ? bands2(lamp, ENEMY_BULLET * 0.62, ENEMY_BULLET) : bands2(lamp, ENEMY_SHADOW, ENEMY_LIT);
      col += pl;
      // We are looking at the slab face: a cross-section of a creature whose
      // slice is rotated relative to ours. Flat side colour, hatched.
      if (e.y > e.x - 0.002) {
        float side = dot(uEnemyPos[ei] - uCamPos, uSliceN);
        vec3 sideCol = payload ? ENEMY_BULLET : (side >= 0.0 ? ANA : KATA);
        vec4 rel = p - uEnemyPos[ei];
        float hatch = step(0.5, fract(dot(rel, uSliceR + uSliceF) * 6.0 + uTime * 0.5));
        col = mix(sideCol, ENEMY_LIT, 0.35 * hatch);
      } else {
        // Inner rim: on a round body of radius R, a hit whose normal makes cos = c with the
        // view lies ~R c^2 / 2 inside the silhouette. Ink the first pixel of that, so the
        // outline straddles the edge and the white/black boundary is antialiased.
        // R is a typical radius per kind (thin legs get a slightly thick rim; fine).
        float c = clamp(dot(n, -rd), 0.0, 1.0);
        float insidePx = CREATURE_RIM[enemyKind(ei)] * uEnemyState[ei].y * c * c * 0.5 / (px * t);
        inner = 1.0 - smoothstep(0.5, 1.5, insidePx);
      }
      if (uEnemyState[ei].z > 0.5 && sin(uTime * 12.0) > 0.0) col = mix(col, vec3(1.0, 0.4, 0.1), 0.45);
      col = mix(col, vec3(1.0), clamp(uEnemyState[ei].x, 0.0, 1.0));
    }
    col = mix(col, FOG, fog);
  }

  // Outlines: black ink for anything involving an enemy, light lines for terrain.
  float line = 1.0 - smoothstep(1.0, 1.8, edgePx);
  bool inkLine = isEnemy || (edgeId >= ID_ENEMY && edgeId < ID_BULLET);
  if (inkLine) col = mix(col, INK, line);
  else if (!(hit && id >= ID_BULLET)) col = mix(col, mix(TERRAIN_EDGE * wTint, FOG, fog * 0.5), line);
  col = mix(col, INK, inner);

  // Glows (deliberately not cel shaded): creatures and bullets near — but not in — our
  // slice light up the space around them, pink (+W, "ana") / blue (−W, "kata").
  // Computed analytically from the exact closest approach of the visible part of the ray
  // (0..t) — taking the minimum over march steps instead drew contour bands.
  float tVis = hit ? t : 90.0;
  vec4 rayEnd = toWorld(rd * tVis) - uCamPos;
  for (int i = 0; i < MAX_ENEMIES; i++) {
    if (i >= uEnemyCount) break;
    float sc = uEnemyState[i].y;
    vec3 gs = CREATURE_GLOW[enemyKind(i)]; // y0, y1, radius
    vec4 a = uEnemyPos[i] + UP * gs.x * sc;
    float dist = raySegmentDistance(rayEnd, a, UP * (gs.y - gs.x) * sc) - gs.z * sc;
    float side = dot(uEnemyPos[i] - uCamPos, uSliceN);
    float glow = exp(-max(dist, 0.0) * 2.8) * (hit && id == ID_ENEMY + i ? 0.07 : 0.28);
    col += (side >= 0.0 ? ANA : KATA) * glow * sc;
  }
  // Bullets glow around their trail (the 4D segment back to where they were BULLET_TRAIL.time
  // ago), not just their head, and the trail has a bright core that tapers to nothing at the tail:
  // direction and speed at a glance, even with time frozen. Like the glows it is only drawn here,
  // never marched, so it is see-through, cannot be hit and costs one closest approach per bullet.
  // Parts of the trail far from our slice in W fade out like everything else.
  // bulletMark: how much bullets show in this pixel. The accumulation pass keeps no history where
  // they do: bullets move, and reprojected or still-frame history would smear them. The trail lies
  // over where the bullet just was, so the mark also covers last frame's position (no ghost).
  float bulletMark = hit && id >= ID_BULLET ? 1.0 : 0.0;
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    vec4 b = uBullet[i];
    vec3 bc = bulletIsPlayers(i) ? PLAYER_BULLET : ENEMY_BULLET;
    vec3 c = segmentApproach(vec4(0.0), vec4(rd * tVis, 0.0), vec4(b.xyz, abs(b.w)), bulletTrail(i));
    float taper = 1.0 - c.z;                // 1 at the head, 0 at the tail
    float dist = c.x - BULLET_R * taper;
    float glowB = exp(-max(dist, 0.0) * 4.0) * 0.45 * (0.35 + 0.65 * taper);
    col += bc * glowB;
    // Core: an antialiased tapered capsule, measured in pixels at its distance along the ray.
    float pxAt = px * max(c.y * tVis, 0.05);
    float core = clamp((TRAIL_R * taper - c.x) / pxAt + 0.5, 0.0, 1.0) * taper;
    col = mix(col, bc, core);
    bulletMark = max(bulletMark, max(glowB, core));
  }

  // Frozen time: slight desaturation.
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum), uSlow * 0.25);

  col = mix(col, vec3(0.35, 0.02, 0.05), uDeath * 0.7);

  // Alpha carries the hit distance (for reprojection in the accumulation pass; needs a float target),
  // stored as -(t + 1) where bullets show (no history there, see bulletMark).
  col = pow(clamp(col, 0.0, 1.0), vec3(0.4545));
#ifdef DITHER_OUTPUT
  col = dither8(col); // 8-bit march target (no float targets): dither here, else in the resolve pass
#endif
  float tOut = hit ? t : 1000.0;
  gl_FragColor = vec4(col, bulletMark > 0.01 ? -(tOut + 1.0) : tOut);
}
`;
