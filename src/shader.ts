import { BODY, BULLET_R, BULLET_TRAIL, CEILING_Y } from './sdf';

/*
 * The renderer works in *slice coordinates*: a 3D point x = (right, up, forward)
 * relative to the player's eye, inside the player's hyperplane. Every point the
 * raymarcher ever evaluates lies in that hyperplane, so each frame the CPU turns
 * every 4D primitive into an affine map  q(x) = A·x + q0  into the primitive's
 * local 4D frame. The GPU then only does cheap 3D work.
 *
 * Uniform budget: WebGL2 only guarantees 224 fragment uniform vectors (and hardened
 * Firefox reports exactly that), so keep UNIFORM_VECTORS below it.
 */
export const MAX_PRIMS = 22;
export const MAX_ENEMIES = 8;
export const MAX_BULLETS = 24;
const SCALAR_UNIFORMS = 11;
// Bullets: one vec4 each, plus their trails packed four to a uvec4 (8 bits per component).
export const UNIFORM_VECTORS = MAX_PRIMS * 7 + MAX_ENEMIES * 3 + MAX_BULLETS + MAX_BULLETS / 4 + SCALAR_UNIFORMS;
export const UNIFORM_LIMIT = 224;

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
uniform vec3 uLight3;   // light direction projected into the slice
uniform ivec4 uCounts; // x: primitives, y: enemies, z: bullets
#define uPrimCount uCounts.x
#define uEnemyCount uCounts.y
#define uBulletCount uCounts.z

// Primitive i in slice coordinates: q = A0*x.x + A1*x.y + A2*x.z + Q0
uniform vec4 uPrimA0[MAX_PRIMS];
uniform vec4 uPrimA1[MAX_PRIMS];
uniform vec4 uPrimA2[MAX_PRIMS];
uniform vec4 uPrimQ0[MAX_PRIMS];
uniform vec4 uPrimSize[MAX_PRIMS];
uniform vec4 uPrimParam[MAX_PRIMS]; // TwistBox: x = twist per Y, y = twist per W, z = Lipschitz scale; w = type
uniform vec4 uPrimBound[MAX_PRIMS]; // bounding sphere in slice coords: xyz centre, w radius

// Enemies stay in 4D world space (few of them, their own hyperplanes).
uniform vec4 uEnemyPos[MAX_ENEMIES];
uniform vec4 uEnemyNormal[MAX_ENEMIES];
uniform vec4 uEnemyState[MAX_ENEMIES]; // x: hit flash, y: scale, z: sees player

// Bullets: xyz = slice coords, w = offset from our slice (sign: >= 0 player, < 0 enemy)
uniform vec4 uBullet[MAX_BULLETS];
// Trail of bullet i: byte i % 4 of element i / 4 holds, per component (slice xyz, offset), the 4D
// vector from the head back to where the bullet was BULLET_TRAIL.time ago, as snorm8 of TRAIL_MAX.
uniform uvec4 uBulletTrail[MAX_BULLETS / 4];

const float BODY_R = ${f(BODY.radius)};
const float SEG_A = ${f(BODY.segA)};
const float SEG_B = ${f(BODY.segB)};
const float HEAD_Y = ${f(BODY.headY)};
const float HEAD_R = ${f(BODY.headR)};
const float THICK = ${f(BODY.thick)};
const float BULLET_R = ${f(BULLET_R)};
const float TRAIL_MAX = ${f(BULLET_TRAIL.maxLen)};
const float TRAIL_R = ${f(BULLET_TRAIL.radius)};
const float CEILING_Y = ${f(CEILING_Y)};
const vec4 UP = vec4(0.0, 1.0, 0.0, 0.0);

const int ID_FLOOR = 0;
const int ID_CEILING = 99; // still < ID_ENEMY: counts as terrain
const int ID_ENEMY = 100;
const int ID_BULLET = 200;

vec4 toWorld(vec3 x) {
  return uCamPos + uSliceR * x.x + UP * x.y + uSliceF * x.z;
}

// Colour keyed to the absolute W coordinate: the world's "depth hue".
vec3 wHue(float w) {
  return 0.6 + 0.4 * cos(6.28318 * (w / 9.0 + vec3(0.0, 0.33, 0.67)));
}
const vec3 ANA = vec3(1.0, 0.35, 0.65);   // +W side
const vec3 KATA = vec3(0.25, 0.75, 1.0);  // -W side

float primSDF(int i, vec3 x) {
  vec4 q = uPrimA0[i] * x.x + uPrimA1[i] * x.y + uPrimA2[i] * x.z + uPrimQ0[i];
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

// withCeiling = false for shadow rays: the sun shines in through the ceiling.
float mapWorld(vec3 x, out int id, bool withCeiling) {
  float d = uCamPos.y + x.y; // floor at world y = 0
  id = ID_FLOOR;
  float dc = CEILING_Y - uCamPos.y - x.y;
  if (withCeiling && dc < d) { d = dc; id = ID_CEILING; }
  for (int i = 0; i < MAX_PRIMS; i++) {
    if (i >= uPrimCount) break;
    // The true distance is never less than the distance to the bounding sphere,
    // so if that alone cannot beat the current best, skip the full evaluation.
    vec4 bs = uPrimBound[i];
    if (length(x - bs.xyz) - bs.w >= d) continue;
    float di = primSDF(i, x);
    if (di < d) { d = di; id = i + 1; }
  }
  return d;
}

// x: distance to the body inside its own hyperplane, y: distance to its slab
vec2 enemyParts(vec4 p, int i) {
  vec4 q = p - uEnemyPos[i];
  vec4 n = uEnemyNormal[i];
  float sc = uEnemyState[i].y;
  float a = dot(q, n);
  vec4 qp = q - a * n;
  vec4 s = qp;
  s.y -= clamp(s.y, SEG_A, SEG_B);
  float body = length(s) - BODY_R * sc;
  vec4 h = qp;
  h.y -= HEAD_Y;
  float head = length(h) - HEAD_R * sc;
  return vec2(min(body, head), abs(a) - THICK);
}

float mapEnemies(vec4 p, out int id) {
  float d = 1e9;
  id = -1;
  for (int i = 0; i < MAX_ENEMIES; i++) {
    if (i >= uEnemyCount) break;
    vec2 e = enemyParts(p, i);
    float di = max(e.x, e.y);
    if (di < d) { d = di; id = i; }
  }
  return d;
}

float mapBullets(vec3 x, out int id) {
  float d = 1e9;
  id = -1;
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    vec4 b = uBullet[i];
    float di = length(vec4(x - b.xyz, b.w)) - BULLET_R;
    if (di < d) { d = di; id = i; }
  }
  return d;
}

bool bulletIsPlayers(int i) { return uBullet[i].w >= 0.0; }

float map(vec3 x) {
  int a; int b; int c;
  return min(mapWorld(x, a, true), min(mapEnemies(toWorld(x), b), mapBullets(x, c)));
}

float mapSolid(vec3 x) {
  int a; int b;
  return min(mapWorld(x, a, false), mapEnemies(toWorld(x), b));
}

// Distance to one surface, by the id the march uses.
float surfaceSDF(int sid, vec3 x) {
  if (sid == ID_FLOOR) return uCamPos.y + x.y;
  if (sid == ID_CEILING) return CEILING_Y - uCamPos.y - x.y;
  if (sid >= ID_ENEMY) {
    vec2 e = enemyParts(toWorld(x), sid - ID_ENEMY);
    return max(e.x, e.y);
  }
  return primSDF(sid - 1, x);
}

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

// Tetrahedral gradient: 4 distance evaluations instead of 6.
vec3 calcNormal(vec3 x) {
  const float h = 0.002;
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * map(x + k.xyy * h) + k.yyx * map(x + k.yyx * h) +
                   k.yxy * map(x + k.yxy * h) + k.xxx * map(x + k.xxx * h));
}

float softShadow(vec3 ro, vec3 rd) {
  float res = 1.0;
  float t = 0.05;
  for (int i = 0; i < 24; i++) {
    float h = mapSolid(ro + rd * t);
    res = min(res, 10.0 * h / t);
    if (res < 0.3) return 0.0; // only used through smoothstep(0.3, 0.7, ·): fully dark already
    t += clamp(h, 0.05, 0.6);
    if (t > 14.0) break;
  }
  return clamp(res, 0.0, 1.0);
}

float gridLine(float v, float width) {
  float fw = max(fwidth(v), 1e-4);
  float g = abs(fract(v + 0.5) - 0.5);
  return 1.0 - smoothstep(width, width + fw * 1.5, g);
}

// --- Cel palette (linear RGB; gamma is applied at the end) ---
// Terrain is near-black in three flat bands, enemies are white in two, the sky is flat grey.
const vec3 SKY = vec3(0.42, 0.42, 0.44);
const vec3 FOG = vec3(0.018, 0.018, 0.022);   // distance fog: keeps far terrain dark
const vec3 TERRAIN_SHADOW = vec3(0.0015, 0.0015, 0.002);
const vec3 TERRAIN_MID = vec3(0.005, 0.005, 0.006);
const vec3 TERRAIN_LIT = vec3(0.011, 0.011, 0.013);
const vec3 TERRAIN_EDGE = vec3(0.09, 0.09, 0.10);   // silhouette/crease lines on terrain
const vec3 ENEMY_LIT = vec3(1.0);
const vec3 ENEMY_SHADOW = vec3(0.70, 0.70, 0.73);
const vec3 INK = vec3(0.0);                          // outlines around enemies
const vec3 PLAYER_BULLET = vec3(0.55, 1.0, 1.0);
const vec3 ENEMY_BULLET = vec3(1.0, 0.45, 0.08);

// Light quantised into flat bands, with a narrow blend at each step so the band
// boundaries come out antialiased instead of stair-stepped.
vec3 bands3(float l, vec3 lo, vec3 mid, vec3 hi) {
  return mix(mix(lo, mid, smoothstep(0.06, 0.10, l)), hi, smoothstep(0.42, 0.48, l));
}
vec3 bands2(float l, vec3 lo, vec3 hi) { return mix(lo, hi, smoothstep(0.42, 0.48, l)); }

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

  for (int s = 0; s < 110; s++) {
    vec3 x = rd * t;
    int wid; int eid; int bid;
    float dw = mapWorld(x, wid, true);
    float de = mapEnemies(toWorld(x), eid);
    float db = mapBullets(x, bid);
    float ds = dw; int sid = wid;
    if (de < ds) { ds = de; sid = ID_ENEMY + eid; }
    float r = ds / (px * max(t, 0.05));
    bool near = r < 2.0;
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

  if (hit) {
    vec3 x = rd * t;
    vec4 p = toWorld(x);
    vec3 n = calcNormal(x);
    vec3 L = uLight3;
    float dif = clamp(dot(n, L), 0.0, 1.0);
    float sh = dif > 0.0 ? smoothstep(0.3, 0.7, softShadow(x + n * 0.01, L)) : 0.0;
    float l = dif * sh;

    if (isTerrain) {
      col = bands3(l, TERRAIN_SHADOW, TERRAIN_MID, TERRAIN_LIT);
      if (id == ID_FLOOR) {
        // No ground grid, except W lines that only appear when your slice is tilted:
        // a direct cue for rotation.
        float tilt = length(uSliceN.xyz); // 0 when your slice is untilted
        float gw = gridLine(p.w, 0.02) * smoothstep(0.03, 0.2, tilt);
        col = mix(col, wHue(p.w + 4.5) * 0.35, gw);
      }
    } else if (id >= ID_BULLET) {
      col = bulletIsPlayers(id - ID_BULLET) ? PLAYER_BULLET : ENEMY_BULLET;
    } else {
      int ei = id - ID_ENEMY;
      vec2 e = enemyParts(p, ei);
      col = bands2(l, ENEMY_SHADOW, ENEMY_LIT);
      // We are looking at the slab face: a cross-section of a creature whose
      // slice is rotated relative to ours. Flat side colour, hatched.
      if (e.y > e.x - 0.002) {
        float side = dot(uEnemyPos[ei] - uCamPos, uSliceN);
        vec3 sideCol = side >= 0.0 ? ANA : KATA;
        vec4 rel = p - uEnemyPos[ei];
        float hatch = step(0.5, fract(dot(rel, uSliceR + uSliceF) * 6.0 + uTime * 0.5));
        col = mix(sideCol, ENEMY_LIT, 0.35 * hatch);
      } else {
        // Inner rim: on a round body of radius R, a hit whose normal makes cos = c with the
        // view lies ~R c^2 / 2 inside the silhouette. Ink the first pixel of that, so the
        // outline straddles the edge and the white/black boundary is antialiased.
        float c = clamp(dot(n, -rd), 0.0, 1.0);
        float insidePx = BODY_R * uEnemyState[ei].y * c * c * 0.5 / (px * t);
        inner = 1.0 - smoothstep(0.3, 1.1, insidePx);
      }
      if (uEnemyState[ei].z > 0.5 && sin(uTime * 12.0) > 0.0) col = mix(col, vec3(1.0, 0.4, 0.1), 0.45);
      col = mix(col, vec3(1.0), clamp(uEnemyState[ei].x, 0.0, 1.0));
    }
    col = mix(col, FOG, fog);
  }

  // Outlines: black ink for anything involving an enemy, light lines for terrain.
  float line = 1.0 - smoothstep(0.6, 1.4, edgePx);
  bool inkLine = isEnemy || (edgeId >= ID_ENEMY && edgeId < ID_BULLET);
  if (inkLine) col = mix(col, INK, line);
  else if (!(hit && id >= ID_BULLET)) col = mix(col, mix(TERRAIN_EDGE, FOG, fog * 0.5), line);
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
    vec4 a = uEnemyPos[i] + UP * SEG_A;
    float dist = raySegmentDistance(rayEnd, a, UP * (HEAD_Y - SEG_A)) - BODY_R * sc;
    float side = dot(uEnemyPos[i] - uCamPos, uSliceN);
    float glow = exp(-max(dist, 0.0) * 2.8) * (hit && id == ID_ENEMY + i ? 0.07 : 0.28);
    col += (side >= 0.0 ? ANA : KATA) * glow * sc;
  }
  // Bullets glow around their trail (the 4D segment back to where they were BULLET_TRAIL.time
  // ago), not just their head, and the trail has a bright core that tapers to nothing at the tail:
  // direction and speed at a glance, even with time frozen. Like the glows it is only drawn here,
  // never marched, so it is see-through, cannot be hit and costs one closest approach per bullet.
  // Parts of the trail far from our slice in W fade out like everything else.
  for (int i = 0; i < MAX_BULLETS; i++) {
    if (i >= uBulletCount) break;
    vec4 b = uBullet[i];
    vec3 bc = bulletIsPlayers(i) ? PLAYER_BULLET : ENEMY_BULLET;
    vec3 c = segmentApproach(vec4(0.0), vec4(rd * tVis, 0.0), vec4(b.xyz, abs(b.w)), bulletTrail(i));
    float taper = 1.0 - c.z;                // 1 at the head, 0 at the tail
    float dist = c.x - BULLET_R * taper;
    col += bc * exp(-max(dist, 0.0) * 4.0) * 0.45 * (0.35 + 0.65 * taper);
    // Core: an antialiased tapered capsule, measured in pixels at its distance along the ray.
    float pxAt = px * max(c.y * tVis, 0.05);
    float core = clamp((TRAIL_R * taper - c.x) / pxAt + 0.5, 0.0, 1.0) * taper;
    col = mix(col, bc, core);
  }

  // Frozen time: slight desaturation.
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum), uSlow * 0.25);

  col = mix(col, vec3(0.35, 0.02, 0.05), uDeath * 0.7);

  // Alpha carries the hit distance (for reprojection in the accumulation pass; needs a float target).
  gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(0.4545)), hit ? t : 1000.0);
}
`;
