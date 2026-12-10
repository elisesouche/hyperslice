import {
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import { Game } from './game';
import { UP } from './math4d';
import { accumulateFragment, fullscreenVertex, fxaaFragment } from './post';
import { BODY, primBoundRadius, primExtentAlong } from './sdf';
import {
  MAX_BULLETS,
  MAX_ENEMIES,
  MAX_PRIMS,
  UNIFORM_LIMIT,
  UNIFORM_VECTORS,
  fragmentShader,
  vertexShader,
} from './shader';

const fill = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
const LIGHT = new Vector4(0.45, 0.9, 0.3, 0.35).normalize();
/** Frames averaged while the view is still (after that it becomes a moving average). */
const MAX_ACCUM = 16;

function halton(i: number, base: number): number {
  let f = 1, r = 0;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/**
 * Pipeline per frame:
 *   1. raymarch the slice at `renderScale` resolution (with a sub-pixel jitter)
 *   2. blend into an accumulation buffer — while the view is still, jittered frames
 *      average into a supersampled image (time is nearly frozen then, so this is the
 *      common case when you stop to think)
 *   3. FXAA + bilinear upscale to the full-resolution canvas
 */
export class SliceRenderer {
  readonly renderer: WebGLRenderer;
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: ShaderMaterial;
  private accMaterial: ShaderMaterial;
  private fxaaMaterial: ShaderMaterial;
  private sceneMarch = new Scene();
  private sceneAcc = new Scene();
  private sceneOut = new Scene();
  private rtMarch: WebGLRenderTarget;
  private rtAcc: [WebGLRenderTarget, WebGLRenderTarget];
  private accIndex = 0;
  private accCount = 0;
  private frameIndex = 0;
  private lastView: number[] = [];
  private lastScene: number[] = [];
  /** Fraction of the canvas' CSS resolution we raymarch at. */
  renderScale = 0.5;
  private cssSize = new Vector2(1, 1);

  // Scratch vectors (render runs every frame).
  private tA = new Vector4();
  private tN = new Vector4();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const gl = this.renderer.getContext();
    const available = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) as number;
    if (UNIFORM_VECTORS > Math.min(UNIFORM_LIMIT, available)) {
      throw new Error(`Shader needs ${UNIFORM_VECTORS} uniform vectors, this browser allows ${available}`);
    }

    const v4s = (n: number) => fill(n, () => new Vector4());
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uRes: { value: new Vector2() },
        uJitter: { value: new Vector2() },
        uTime: { value: 0 },
        uCamPos: { value: new Vector4() },
        uSliceR: { value: new Vector4() },
        uSliceF: { value: new Vector4() },
        uSliceN: { value: new Vector4() },
        uCamF3: { value: new Vector3() },
        uCamU3: { value: new Vector3() },
        uLight3: { value: new Vector3() },
        uSlow: { value: 0 },
        uDeath: { value: 0 },
        uPrimCount: { value: 0 },
        uEnemyCount: { value: 0 },
        uBulletCount: { value: 0 },
        uPrimA0: { value: v4s(MAX_PRIMS) },
        uPrimA1: { value: v4s(MAX_PRIMS) },
        uPrimA2: { value: v4s(MAX_PRIMS) },
        uPrimQ0: { value: v4s(MAX_PRIMS) },
        uPrimSize: { value: v4s(MAX_PRIMS) },
        uPrimColor: { value: v4s(MAX_PRIMS) },
        uPrimBound: { value: v4s(MAX_PRIMS) },
        uEnemyPos: { value: v4s(MAX_ENEMIES) },
        uEnemyNormal: { value: v4s(MAX_ENEMIES) },
        uEnemyState: { value: v4s(MAX_ENEMIES) },
        uBullet: { value: v4s(MAX_BULLETS) },
      },
    });

    this.accMaterial = new ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: accumulateFragment,
      depthTest: false,
      depthWrite: false,
      uniforms: { tPrev: { value: null }, tCur: { value: null }, uBlend: { value: 1 } },
    });
    this.fxaaMaterial = new ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: fxaaFragment,
      depthTest: false,
      depthWrite: false,
      uniforms: { tInput: { value: null }, uTexel: { value: new Vector2() }, uStrength: { value: 1 } },
    });

    const quad = new PlaneGeometry(2, 2);
    this.sceneMarch.add(new Mesh(quad, this.material));
    this.sceneAcc.add(new Mesh(quad, this.accMaterial));
    this.sceneOut.add(new Mesh(quad, this.fxaaMaterial));

    const rtOpts = { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter };
    // Half-float keeps the running average free of 8-bit banding where supported.
    const accType = this.renderer.extensions.has('EXT_color_buffer_float') ? HalfFloatType : UnsignedByteType;
    this.rtMarch = new WebGLRenderTarget(1, 1, { ...rtOpts, type: UnsignedByteType });
    this.rtAcc = [
      new WebGLRenderTarget(1, 1, { ...rtOpts, type: accType }),
      new WebGLRenderTarget(1, 1, { ...rtOpts, type: accType }),
    ];
  }

  resize(width: number, height: number): void {
    this.cssSize.set(width, height);
    this.renderer.setSize(width, height, false);
    const w = Math.max(1, Math.floor(width * this.renderScale));
    const h = Math.max(1, Math.floor(height * this.renderScale));
    this.rtMarch.setSize(w, h);
    this.rtAcc[0].setSize(w, h);
    this.rtAcc[1].setSize(w, h);
    (this.material.uniforms.uRes.value as Vector2).set(w, h);
    (this.fxaaMaterial.uniforms.uTexel.value as Vector2).set(1 / w, 1 / h);
    this.accCount = 0;
  }

  setRenderScale(scale: number): void {
    this.renderScale = Math.max(0.2, Math.min(1, scale));
    this.resize(this.cssSize.x, this.cssSize.y);
  }

  /** Has anything that affects the image changed noticeably since last frame? */
  private viewChanged(game: Game): boolean {
    const p = game.player;
    const view = [
      ...p.pos.toArray(), ...p.right.toArray(), ...p.forward.toArray(), ...p.normal.toArray(), p.pitch,
      game.state === 'playing' ? 0 : 1,
    ];
    const moving = game.state !== 'playing' || game.timeScale > 0.1;
    const camChanged = view.length !== this.lastView.length || view.some((v, i) => Math.abs(v - this.lastView[i]) > 1e-6);
    this.lastView = view;

    // Things in the world: slow creeping (time is ~frozen) blends in fine, but sudden
    // changes — a bullet appearing, an enemy dying or jumping — must restart the average.
    const scene = [game.bullets.length];
    for (const e of game.enemies) scene.push(e.alive ? 1 : 0, ...e.pos.toArray(), ...e.normal.toArray());
    const sceneChanged =
      scene.length !== this.lastScene.length ||
      scene[0] !== this.lastScene[0] ||
      scene.some((v, i) => Math.abs(v - this.lastScene[i]) > 0.02);
    this.lastScene = scene;

    const changed = moving || camChanged || sceneChanged;
    return changed;
  }

  render(game: Game): void {
    const u = this.material.uniforms;
    const p = game.player;
    const eye = p.eye();
    const R = p.right, F = p.forward, N = p.normal;

    if (this.viewChanged(game)) this.accCount = 0;
    this.frameIndex++;
    const jitter = u.uJitter.value as Vector2;
    if (this.accCount === 0) jitter.set(0, 0);
    else jitter.set(halton((this.frameIndex % 64) + 1, 2) - 0.5, halton((this.frameIndex % 64) + 1, 3) - 0.5);

    u.uTime.value = game.gameTime;
    (u.uCamPos.value as Vector4).copy(eye);
    (u.uSliceR.value as Vector4).copy(R);
    (u.uSliceF.value as Vector4).copy(F);
    (u.uSliceN.value as Vector4).copy(N);
    // Camera axes in slice coordinates (right, up, forward): only pitch remains.
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    (u.uCamF3.value as Vector3).set(0, sp, cp);
    (u.uCamU3.value as Vector3).set(0, cp, -sp);
    (u.uLight3.value as Vector3).set(LIGHT.dot(R), LIGHT.dot(UP), LIGHT.dot(F)).normalize();
    u.uSlow.value = game.state === 'playing' ? 1 - game.timeScale : 0;
    u.uDeath.value = game.state === 'dead' ? game.deathFade : 0;

    // Primitives: keep only those that actually cut our hyperplane, and express
    // each as an affine map from slice coordinates into its local 4D frame.
    let np = 0;
    for (const prim of game.level.prims) {
      if (np >= MAX_PRIMS) break;
      const inv = prim.invRot;
      const dist = this.tA.copy(prim.pos).sub(eye).dot(N);
      const extent = primExtentAlong(prim, this.tN.copy(N).applyMatrix4(inv));
      if (Math.abs(dist) > extent) continue;
      u.uPrimA0.value[np].copy(R).applyMatrix4(inv);
      u.uPrimA1.value[np].copy(UP).applyMatrix4(inv);
      u.uPrimA2.value[np].copy(F).applyMatrix4(inv);
      u.uPrimQ0.value[np].copy(eye).sub(prim.pos).applyMatrix4(inv);
      u.uPrimSize.value[np].copy(prim.size);
      u.uPrimColor.value[np].set(prim.color.x, prim.color.y, prim.color.z, prim.type);
      // Bounding sphere: the 4D ball cut by our hyperplane is a 3D ball.
      const rel = this.tA.copy(prim.pos).sub(eye);
      const rb = primBoundRadius(prim);
      u.uPrimBound.value[np].set(rel.dot(R), rel.dot(UP), rel.dot(F), Math.sqrt(Math.max(0, rb * rb - dist * dist)));
      np++;
    }
    u.uPrimCount.value = np;

    // Enemies (4D): skip anything that's fully gone.
    let n = 0;
    for (const e of game.enemies) {
      if (n >= MAX_ENEMIES) break;
      if (!e.alive && e.dying >= 1) continue;
      // Too far from our slice to be seen or even to glow.
      if (Math.abs(this.tA.copy(e.pos).sub(eye).dot(N)) > BODY.radius + BODY.thick + 1.6) continue;
      u.uEnemyPos.value[n].copy(e.pos);
      u.uEnemyNormal.value[n].copy(e.normal);
      u.uEnemyState.value[n].set(e.flash, Math.max(0.001, e.scale), e.seesPlayer && e.alive ? 1 : 0, 0);
      n++;
    }
    u.uEnemyCount.value = n;

    // Bullets: slice coordinates + offset from our slice; the sign encodes the owner.
    let b = 0;
    for (const bl of game.bullets) {
      if (b >= MAX_BULLETS) break;
      const rel = this.tA.copy(bl.pos).sub(eye);
      const off = Math.abs(rel.dot(N));
      if (off > 2.5) continue; // too far to be seen or to glow
      const w = bl.owner === 'player' ? off : -(off + 1e-4);
      u.uBullet.value[b].set(rel.dot(R), rel.dot(UP), rel.dot(F), w);
      b++;
    }
    u.uBulletCount.value = b;

    const r = this.renderer;
    // 1. raymarch
    r.setRenderTarget(this.rtMarch);
    r.render(this.sceneMarch, this.camera);
    // 2. accumulate
    const prev = this.rtAcc[this.accIndex];
    const next = this.rtAcc[1 - this.accIndex];
    this.accMaterial.uniforms.tPrev.value = prev.texture;
    this.accMaterial.uniforms.tCur.value = this.rtMarch.texture;
    this.accMaterial.uniforms.uBlend.value = 1 / (this.accCount + 1);
    r.setRenderTarget(next);
    r.render(this.sceneAcc, this.camera);
    this.accIndex = 1 - this.accIndex;
    this.accCount = Math.min(this.accCount + 1, MAX_ACCUM - 1);
    // 3. FXAA + upscale (fade FXAA out as supersampling takes over)
    this.fxaaMaterial.uniforms.tInput.value = next.texture;
    this.fxaaMaterial.uniforms.uStrength.value = Math.max(0, 1 - (this.accCount - 1) / 4);
    r.setRenderTarget(null);
    r.render(this.sceneOut, this.camera);
  }
}
