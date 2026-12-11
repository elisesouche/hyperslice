/**
 * Post-processing: temporal upsampling. The raymarch runs at a fraction of the canvas
 * resolution with a sub-pixel jitter; while the view is still, every frame's samples are
 * splatted into a full-resolution buffer at their true (jittered) positions, so a still
 * image converges to sharp, antialiased native resolution instead of a blurry upscale.
 */

export const fullscreenVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Accumulation at output resolution. rgb = weighted sum of colours, a = sum of weights.
 * Each output pixel takes the 2x2 nearest low-res samples, weighted by a Gaussian of
 * their distance (in output pixels) to the pixel centre, and adds them to its history.
 *
 * History: when the view is still, the same pixel of the previous buffer. When it moves
 * (temporal antialiasing), the pixel's 4D hit point (from the hit distance the raymarch
 * stores in alpha) is projected into the previous camera and the history read there —
 * unless the point is not in the previous slice (you moved in W or rotated the slice), or
 * falls off screen. Moving history is clamped to the colours around the pixel in the
 * current frame (so moving creatures don't leave ghosts) and its weight is capped (so it
 * keeps updating). Where there is no history, the pixel is seeded with a bilinear upscale.
 *
 * Pixels the raymarch marked as showing a bullet (negative alpha) take no history at all, moving or
 * not: bullets move, so any history smears them.
 */
export const accumulateFragment = /* glsl */ `
uniform sampler2D tPrev;
uniform sampler2D tCur;
uniform vec2 uCurSize;  // low-res size (pixels)
uniform vec2 uOutSize;  // output size (pixels)
uniform vec2 uJitter;   // the jitter this frame was rendered with, in low-res pixels
uniform float uReset;   // 1: start over everywhere
uniform float uMoving;  // 1: camera or scene changed since last frame: reproject + clamp
uniform float uDecay;   // < 1: old samples fade, so slow changes in a "frozen" world blend in
// Current and previous camera: eye (4D), slice right/forward (4D), previous slice normal,
// and the pitched camera axes in slice coordinates (as in the raymarch shader).
uniform vec4 uEye;
uniform vec4 uRight;
uniform vec4 uFwd;
uniform vec3 uCamF3;
uniform vec3 uCamU3;
uniform vec4 uPrevEye;
uniform vec4 uPrevRight;
uniform vec4 uPrevFwd;
uniform vec4 uPrevNormal;
uniform vec3 uPrevCamF3;
uniform vec3 uPrevCamU3;
varying vec2 vUv;

const float SEED_WEIGHT = 0.5;
const float SIGMA = 0.45;          // output pixels
const float MOVING_HISTORY = 6.0;  // max history weight while moving (~ new frame gets 10%)
const vec4 UP = vec4(0.0, 1.0, 0.0, 0.0);

vec4 cur(vec2 texel) { return texture2D(tCur, (texel + 0.5) / uCurSize); }

void main() {
  vec2 toOut = uOutSize / uCurSize;
  vec2 lc = gl_FragCoord.xy / toOut;          // this pixel's centre in low-res pixel units
  vec2 base = floor(lc - 0.5 - uJitter);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      vec2 texel = base + vec2(float(i), float(j));
      vec2 d = (lc - (texel + 0.5 + uJitter)) * toOut;
      float w = exp(-dot(d, d) / (2.0 * SIGMA * SIGMA));
      sum += w * cur(texel).rgb;
      wsum += w;
    }
  }
  vec4 acc = vec4(sum, wsum);
  vec4 seed = vec4(texture2D(tCur, vUv).rgb, 1.0) * SEED_WEIGHT;

  if (uReset > 0.5) { gl_FragColor = seed; return; }
  // Bullets in this pixel: this frame only.
  vec2 near = floor(lc - uJitter);
  float a = cur(near).a;
  if (a < 0.0) { gl_FragColor = acc; return; }
  if (uMoving < 0.5) { gl_FragColor = acc + texture2D(tPrev, vUv) * uDecay; return; }

  // Reproject: this pixel's hit point, from the nearest low-res sample's distance.
  float t = a;
  vec2 uv = (gl_FragCoord.xy * 2.0 - uOutSize) / uOutSize.y;
  vec3 rd = normalize(uCamF3 * 1.5 + vec3(1.0, 0.0, 0.0) * uv.x + uCamU3 * uv.y);
  vec4 p = uEye + uRight * (rd.x * t) + UP * (rd.y * t) + uFwd * (rd.z * t);
  vec4 rel = p - uPrevEye;
  vec3 x = vec3(dot(rel, uPrevRight), rel.y, dot(rel, uPrevFwd));
  float z = dot(x, uPrevCamF3);
  vec2 puv = vec2(x.x, dot(x, uPrevCamU3)) / max(z, 1e-4) * 1.5;
  vec2 prevUv = (puv * uOutSize.y + uOutSize) * 0.5 / uOutSize;
  bool valid = z > 0.0 && abs(dot(rel, uPrevNormal)) < 0.05 + 0.002 * t &&
               all(greaterThanEqual(prevUv, vec2(0.0))) && all(lessThanEqual(prevUv, vec2(1.0)));
  if (!valid) { gl_FragColor = seed + acc; return; }

  vec4 hist = texture2D(tPrev, prevUv) * uDecay;
  // Clamp the history colour to the current neighbourhood.
  vec3 lo = vec3(1e9), hi = vec3(-1e9);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec3 c = cur(near + vec2(float(i), float(j))).rgb;
      lo = min(lo, c); hi = max(hi, c);
    }
  }
  float hw = min(hist.a, MOVING_HISTORY);
  vec3 hc = clamp(hist.rgb / max(hist.a, 1e-4), lo, hi);
  gl_FragColor = vec4(hc * hw, hw) + acc;
}
`;

/**
 * Dither added before an 8-bit write: triangular noise of ±1 LSB (interleaved gradient noise, static
 * per pixel so it doesn't shimmer). Dark W-tinted gradients (fog, glows) otherwise band, and each
 * channel steps at a different place, so the bands come out coloured.
 */
export const DITHER_GLSL = /* glsl */ `
vec3 dither8(vec3 c) {
  float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float b = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  return c + (a - b) / 255.0;
}
`;

/** Display: normalise the accumulated sum. */
export const resolveFragment = /* glsl */ `
uniform sampler2D tInput;
varying vec2 vUv;
${DITHER_GLSL}
void main() {
  vec4 acc = texture2D(tInput, vUv);
  gl_FragColor = vec4(dither8(acc.rgb / max(acc.a, 1e-4)), 1.0);
}
`;

/** Fallback without float render targets: plain bilinear upscale. */
export const copyFragment = /* glsl */ `
uniform sampler2D tInput;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(tInput, vUv).rgb, 1.0); }
`;
