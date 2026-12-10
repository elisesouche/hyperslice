/** Post-processing: temporal accumulation (progressive supersampling) and FXAA upscale. */

export const fullscreenVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Running average of jittered frames: out = mix(previous average, new frame, 1 / (n + 1)). */
export const accumulateFragment = /* glsl */ `
uniform sampler2D tPrev;
uniform sampler2D tCur;
uniform float uBlend;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(mix(texture2D(tPrev, vUv).rgb, texture2D(tCur, vUv).rgb, uBlend), 1.0);
}
`;

/**
 * FXAA (after Timothy Lottes' FXAA 3.11 "console" variant), run while upscaling the
 * low-res image to the canvas. `uTexel` is the texel size of the *source* image.
 * `uStrength` fades it out once accumulation has converged (no need to blur then).
 */
export const fxaaFragment = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexel;
uniform float uStrength;
varying vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 tap(vec2 uv) { return texture2D(tInput, uv).rgb; }

void main() {
  vec3 rgbM = tap(vUv);
  if (uStrength <= 0.0) { gl_FragColor = vec4(rgbM, 1.0); return; }

  float lNW = luma(tap(vUv + vec2(-1.0, -1.0) * uTexel));
  float lNE = luma(tap(vUv + vec2( 1.0, -1.0) * uTexel));
  float lSW = luma(tap(vUv + vec2(-1.0,  1.0) * uTexel));
  float lSE = luma(tap(vUv + vec2( 1.0,  1.0) * uTexel));
  float lM = luma(rgbM);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));

  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * 0.25 * (1.0 / 8.0), 1.0 / 128.0);
  float rcpMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * rcpMin, -8.0, 8.0) * uTexel;

  vec3 rgbA = 0.5 * (tap(vUv + dir * (1.0 / 3.0 - 0.5)) + tap(vUv + dir * (2.0 / 3.0 - 0.5)));
  vec3 rgbB = rgbA * 0.5 + 0.25 * (tap(vUv - dir * 0.5) + tap(vUv + dir * 0.5));
  float lB = luma(rgbB);
  vec3 aa = (lB < lMin || lB > lMax) ? rgbA : rgbB;
  gl_FragColor = vec4(mix(rgbM, aa, uStrength), 1.0);
}
`;
