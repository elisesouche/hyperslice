import { BODY, BULLET_R } from './sdf';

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
export const MAX_PRIMS = 20;
export const MAX_ENEMIES = 8;
export const MAX_BULLETS = 24;
const SCALAR_UNIFORMS = 15;
export const UNIFORM_VECTORS = MAX_PRIMS * 7 + MAX_ENEMIES * 3 + MAX_BULLETS + SCALAR_UNIFORMS;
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
uniform float uTime;
uniform vec4 uCamPos;   // eye, 4D world space
uniform vec4 uSliceR;   // slice basis in 4D (up is always world Y)
uniform vec4 uSliceF;
uniform vec4 uSliceN;   // slice normal
uniform vec3 uCamF3;    // camera axes in slice coordinates (includes pitch)
uniform vec3 uCamU3;
uniform vec3 uLight3;   // light direction projected into the slice
uniform float uSlow;
uniform float uDeath;
uniform int uPrimCount;
uniform int uEnemyCount;
uniform int uBulletCount;

// Primitive i in slice coordinates: q = A0*x.x + A1*x.y + A2*x.z + Q0
uniform vec4 uPrimA0[MAX_PRIMS];
uniform vec4 uPrimA1[MAX_PRIMS];
uniform vec4 uPrimA2[MAX_PRIMS];
uniform vec4 uPrimQ0[MAX_PRIMS];
uniform vec4 uPrimSize[MAX_PRIMS];
uniform vec4 uPrimColor[MAX_PRIMS]; // rgb, a = type
uniform vec4 uPrimBound[MAX_PRIMS]; // bounding sphere in slice coords: xyz centre, w radius

// Enemies stay in 4D world space (few of them, their own hyperplanes).
uniform vec4 uEnemyPos[MAX_ENEMIES];
uniform vec4 uEnemyNormal[MAX_ENEMIES];
uniform vec4 uEnemyState[MAX_ENEMIES]; // x: hit flash, y: scale, z: sees player

// Bullets: xyz = slice coords, w = offset from our slice (sign: >= 0 player, < 0 enemy)
uniform vec4 uBullet[MAX_BULLETS];

const float BODY_R = ${f(BODY.radius)};
const float SEG_A = ${f(BODY.segA)};
const float SEG_B = ${f(BODY.segB)};
const float HEAD_Y = ${f(BODY.headY)};
const float HEAD_R = ${f(BODY.headR)};
const float THICK = ${f(BODY.thick)};
const float BULLET_R = ${f(BULLET_R)};
const vec4 UP = vec4(0.0, 1.0, 0.0, 0.0);

const int ID_FLOOR = 0;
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
  int t = int(uPrimColor[i].a + 0.5);
  if (t == 0) return length(q) - s.x;
  if (t == 1) {
    vec4 d = abs(q) - s;
    return length(max(d, 0.0)) + min(max(max(d.x, d.y), max(d.z, d.w)), 0.0);
  }
  vec2 d;
  if (t == 2) d = vec2(length(q.xz) - s.x, length(q.yw) - s.y);
  else d = vec2(length(q.xzw) - s.x, abs(q.y) - s.y);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

float mapWorld(vec3 x, out int id) {
  float d = uCamPos.y + x.y; // floor at world y = 0
  id = ID_FLOOR;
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
  return min(mapWorld(x, a), min(mapEnemies(toWorld(x), b), mapBullets(x, c)));
}

float mapSolid(vec3 x) {
  int a; int b;
  return min(mapWorld(x, a), mapEnemies(toWorld(x), b));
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
  for (int i = 0; i < 28; i++) {
    float h = mapSolid(ro + rd * t);
    res = min(res, 10.0 * h / t);
    if (res < 0.02) break;
    t += clamp(h, 0.05, 0.6);
    if (t > 14.0) break;
  }
  return clamp(res, 0.0, 1.0);
}

float ambientOcclusion(vec3 x, vec3 n) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 1; i <= 3; i++) {
    float h = 0.08 * float(i);
    occ += (h - mapSolid(x + n * h)) * sca;
    sca *= 0.7;
  }
  return clamp(1.0 - 3.5 * occ, 0.0, 1.0);
}

float gridLine(float v, float width) {
  float fw = max(fwidth(v), 1e-4);
  float g = abs(fract(v + 0.5) - 0.5);
  return 1.0 - smoothstep(width, width + fw * 1.5, g);
}

vec3 sky(vec3 rd) {
  vec3 base = mix(vec3(0.93, 0.91, 0.88), vec3(0.62, 0.66, 0.74), smoothstep(-0.05, 0.6, rd.y));
  return mix(base, wHue(uCamPos.w), 0.12);
}

void main() {
  vec2 uv = ((gl_FragCoord.xy + uJitter) * 2.0 - uRes) / uRes.y;
  vec3 rd = normalize(uCamF3 * 1.5 + vec3(1.0, 0.0, 0.0) * uv.x + uCamU3 * uv.y);

  float t = 0.0;
  int id = -1;
  bool hit = false;
  float minE = 1e9; int minEi = -1;
  float minB = 1e9; int minBi = -1;

  for (int s = 0; s < 110; s++) {
    vec3 x = rd * t;
    int wid; int eid; int bid;
    float dw = mapWorld(x, wid);
    float de = mapEnemies(toWorld(x), eid);
    float db = mapBullets(x, bid);
    if (de < minE) { minE = de; minEi = eid; }
    if (db < minB) { minB = db; minBi = bid; }
    float d = dw; id = wid;
    if (de < d) { d = de; id = ID_ENEMY + eid; }
    if (db < d) { d = db; id = ID_BULLET + bid; }
    if (d < 0.0008 * t + 0.0008) { hit = true; break; }
    t += d * 0.92;
    if (t > 90.0) break;
  }

  vec3 col = sky(rd);

  if (hit) {
    vec3 x = rd * t;
    vec4 p = toWorld(x);
    vec3 n = calcNormal(x);
    vec3 L = uLight3;
    float dif = clamp(dot(n, L), 0.0, 1.0);
    float sh = dif > 0.0 ? softShadow(x + n * 0.01, L) : 0.0;
    float ao = ambientOcclusion(x, n);
    float fre = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 3.0);

    vec3 alb;
    vec3 emit = vec3(0.0);

    if (id == ID_FLOOR) {
      alb = mix(vec3(0.82, 0.8, 0.76), wHue(p.w), 0.18);
      float g = max(gridLine(p.x, 0.012), gridLine(p.z, 0.012));
      alb *= 1.0 - 0.25 * g;
      // W grid lines only show up when your slice is tilted: a direct cue for rotation.
      float tilt = length(uSliceN.xyz); // 0 when your slice is untilted
      float gw = gridLine(p.w, 0.02) * smoothstep(0.03, 0.2, tilt);
      alb = mix(alb, wHue(p.w + 4.5) * 0.9, gw * 0.85);
    } else if (id >= ID_BULLET) {
      int bi = id - ID_BULLET;
      alb = vec3(0.0);
      emit = bulletIsPlayers(bi) ? vec3(0.7, 1.0, 1.0) * 2.0 : vec3(1.0, 0.55, 0.12) * 2.5;
    } else if (id >= ID_ENEMY) {
      int ei = id - ID_ENEMY;
      vec2 e = enemyParts(p, ei);
      float side = dot(uEnemyPos[ei] - uCamPos, uSliceN);
      vec3 sideCol = side >= 0.0 ? ANA : KATA;
      alb = vec3(0.07, 0.06, 0.1);
      emit = vec3(0.55, 0.3, 1.0) * fre * 1.2;
      // We are looking at the slab face: a cross-section of a creature whose
      // slice is rotated relative to ours. Make the cut glow and hatch it.
      if (e.y > e.x - 0.002) {
        vec4 rel = p - uEnemyPos[ei];
        float hatch = step(0.5, fract(dot(rel, uSliceR + uSliceF) * 6.0 + uTime * 0.5));
        emit = sideCol * (0.6 + 0.4 * hatch);
      }
      emit += vec3(1.0) * uEnemyState[ei].x * 2.0;
      if (uEnemyState[ei].z > 0.5) emit += vec3(1.0, 0.4, 0.1) * 0.25 * (0.5 + 0.5 * sin(uTime * 12.0));
    } else {
      int pi = id - 1;
      alb = uPrimColor[pi].rgb * mix(vec3(1.0), wHue(p.w), 0.3);
    }

    vec3 lin = vec3(0.0);
    lin += dif * sh * vec3(1.15, 1.05, 0.95);
    lin += (0.35 + 0.15 * n.y) * ao * vec3(0.75, 0.82, 0.95);
    lin += fre * 0.12 * ao;
    col = alb * lin + emit;
    col = mix(col, sky(rd), 1.0 - exp(-0.0006 * t * t));
  }

  // Halos for creatures and bullets near — but not in — our slice.
  if (minEi >= 0) {
    float side = dot(uEnemyPos[minEi] - uCamPos, uSliceN);
    vec3 sideCol = side >= 0.0 ? ANA : KATA;
    float glow = exp(-max(minE, 0.0) * 2.2) * (hit && id == ID_ENEMY + minEi ? 0.15 : 0.55);
    col += sideCol * glow * uEnemyState[minEi].y;
  }
  if (minBi >= 0) {
    vec3 bc = bulletIsPlayers(minBi) ? vec3(0.6, 1.0, 1.0) : vec3(1.0, 0.5, 0.1);
    col += bc * exp(-max(minB, 0.0) * 3.0) * 0.9;
  }

  // Frozen time: slight vignette + desaturation.
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum), uSlow * 0.25);
  col *= 1.0 - uSlow * 0.35 * smoothstep(0.6, 1.8, length(uv));

  col = mix(col, vec3(0.35, 0.02, 0.05), uDeath * 0.7);

  gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(0.4545)), 1.0);
}
`;
