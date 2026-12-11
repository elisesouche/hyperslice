import {
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Uniform,
  UniformsGroup,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import { Game } from './game';
import { UP } from './math4d';
import { accumulateFragment, copyFragment, fullscreenVertex, resolveFragment } from './post';
import { BODY, BULLET_TRAIL, CREATURE_MAX_R, primBoundRadius, primExtentAlong, twistLipschitz } from './sdf';
import {
  MAX_BULLETS,
  MAX_ENEMIES,
  MAX_PRIMS,
  DEFAULT_UNIFORM_LIMIT,
  DEFAULT_UNIFORM_VECTORS,
  SCENE_BLOCK_LIMIT,
  SCENE_BLOCK_VECTORS,
  fragmentShader,
  vertexShader,
} from './shader';

const fill = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
const LIGHT = new Vector4(0.45, 0.9, 0.3, 0.35).normalize();
/** Accumulated samples fade by 1/ACCUM_WINDOW per frame, so slow changes in the "frozen" world still show. */
const ACCUM_WINDOW = 32;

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
 *   2. splat its samples into a full-resolution accumulation buffer at their jittered
 *      positions — while the view is still, the image converges to sharp, antialiased
 *      native resolution (time is nearly frozen then, so this is the common case when
 *      you stop to think); while moving, the history is reprojected through the previous
 *      camera and clamped (temporal antialiasing, see post.ts)
 *   3. normalise to the canvas
 * Without float render targets, step 2 is skipped and step 3 is a bilinear upscale.
 */
export class SliceRenderer {
  readonly renderer: WebGLRenderer;
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: ShaderMaterial;
  /** Members of the `Scene` uniform block (see shader.ts), by name. */
  private sceneU: Record<string, Uniform<Vector4[]>> = {};
  private accMaterial: ShaderMaterial;
  private outMaterial: ShaderMaterial;
  private upsample: boolean;
  private sceneMarch = new Scene();
  private sceneAcc = new Scene();
  private sceneOut = new Scene();
  private rtMarch: WebGLRenderTarget;
  private rtAcc: [WebGLRenderTarget, WebGLRenderTarget];
  private accIndex = 0;
  private accCount = 0; // frames accumulated since the last reset
  private frameIndex = 0;
  private lastView: number[] = [];
  private lastState = '';
  private lastLevel = -1;
  private lastScene: number[] = [];
  /** Fraction of the canvas' CSS resolution we raymarch at. */
  renderScale = 0.5;
  private cssSize = new Vector2(1, 1);

  // Scratch vectors (render runs every frame).
  private tA = new Vector4();
  private tN = new Vector4();
  private tT = new Vector4();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const gl = this.renderer.getContext();
    const available = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) as number;
    if (DEFAULT_UNIFORM_VECTORS > Math.min(DEFAULT_UNIFORM_LIMIT, available)) {
      throw new Error(`Shader needs ${DEFAULT_UNIFORM_VECTORS} uniform vectors, this browser allows ${available}`);
    }
    const blockBytes = gl.getParameter((gl as WebGL2RenderingContext).MAX_UNIFORM_BLOCK_SIZE) as number;
    if (SCENE_BLOCK_VECTORS > Math.min(SCENE_BLOCK_LIMIT, blockBytes / 16)) {
      throw new Error(`Shader needs a ${SCENE_BLOCK_VECTORS * 16}-byte uniform block, this browser allows ${blockBytes}`);
    }

    const v4s = (n: number) => fill(n, () => new Vector4());
    // Per-object arrays go in the `Scene` uniform block. three maps UniformsGroup members by
    // order, so this list must match the block declaration in shader.ts exactly.
    const sceneGroup = new UniformsGroup().setName('Scene');
    const sceneLayout: [string, number][] = [
      ['uPrimA0', MAX_PRIMS], ['uPrimA1', MAX_PRIMS], ['uPrimA2', MAX_PRIMS], ['uPrimQ0', MAX_PRIMS],
      ['uPrimSize', MAX_PRIMS], ['uPrimParam', MAX_PRIMS], ['uPrimBound', MAX_PRIMS],
      ['uEnemyPos', MAX_ENEMIES], ['uEnemyNormal', MAX_ENEMIES], ['uEnemyState', MAX_ENEMIES], ['uEnemyFwd', MAX_ENEMIES],
      ['uBullet', MAX_BULLETS],
    ];
    for (const [name, n] of sceneLayout) {
      this.sceneU[name] = new Uniform(v4s(n));
      sceneGroup.add(this.sceneU[name]);
    }
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      uniformsGroups: [sceneGroup],
      uniforms: {
        uRes: { value: new Vector2() },
        uJitter: { value: new Vector2() },
        uMisc: { value: new Vector4() },
        uCamPos: { value: new Vector4() },
        uSliceR: { value: new Vector4() },
        uSliceF: { value: new Vector4() },
        uSliceN: { value: new Vector4() },
        uCamF3: { value: new Vector3() },
        uCamU3: { value: new Vector3() },
        uLight3: { value: new Vector3() },
        uCounts: { value: new Vector4() },
        uBulletTrail: { value: new Uint32Array(MAX_BULLETS) },
      },
    });

    this.accMaterial = new ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: accumulateFragment,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tPrev: { value: null },
        tCur: { value: null },
        uCurSize: { value: new Vector2(1, 1) },
        uOutSize: { value: new Vector2(1, 1) },
        uJitter: { value: new Vector2() },
        uReset: { value: 1 },
        uMoving: { value: 0 },
        uDecay: { value: 1 - 1 / ACCUM_WINDOW },
        uEye: { value: new Vector4() },
        uRight: { value: new Vector4() },
        uFwd: { value: new Vector4() },
        uCamF3: { value: new Vector3() },
        uCamU3: { value: new Vector3() },
        uPrevEye: { value: new Vector4() },
        uPrevRight: { value: new Vector4() },
        uPrevFwd: { value: new Vector4() },
        uPrevNormal: { value: new Vector4() },
        uPrevCamF3: { value: new Vector3() },
        uPrevCamU3: { value: new Vector3() },
      },
    });
    // Sums of samples need a float target; without one, fall back to a plain upscale.
    this.upsample = this.renderer.extensions.has('EXT_color_buffer_float');
    // Without float targets the march writes straight to 8 bits: dither there (see DITHER_GLSL).
    if (!this.upsample) this.material.defines = { DITHER_OUTPUT: '' };
    this.outMaterial = new ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: this.upsample ? resolveFragment : copyFragment,
      depthTest: false,
      depthWrite: false,
      uniforms: { tInput: { value: null } },
    });

    const quad = new PlaneGeometry(2, 2);
    this.sceneMarch.add(new Mesh(quad, this.material));
    this.sceneAcc.add(new Mesh(quad, this.accMaterial));
    this.sceneOut.add(new Mesh(quad, this.outMaterial));

    const rtOpts = { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter };
    // Float when upsampling: its alpha carries the hit distance used for reprojection.
    this.rtMarch = new WebGLRenderTarget(1, 1, { ...rtOpts, type: this.upsample ? HalfFloatType : UnsignedByteType });
    this.rtAcc = [
      new WebGLRenderTarget(1, 1, { ...rtOpts, type: HalfFloatType }),
      new WebGLRenderTarget(1, 1, { ...rtOpts, type: HalfFloatType }),
    ];
  }

  resize(width: number, height: number): void {
    this.cssSize.set(width, height);
    this.renderer.setSize(width, height, false);
    // Render targets must fit MAX_TEXTURE_SIZE. Hardened Firefox clamps it to 2048 (and reports
    // devicePixelRatio 2), so a full-resolution target can easily exceed it: the framebuffer is
    // then incomplete and the screen stays black. Scale down to fit, keeping the aspect ratio.
    const maxTex = this.renderer.getContext().getParameter(this.renderer.getContext().MAX_TEXTURE_SIZE) as number;
    const fit = (v: Vector2) => {
      const k = Math.min(1, maxTex / Math.max(v.x, v.y));
      return v.set(Math.max(1, Math.floor(v.x * k)), Math.max(1, Math.floor(v.y * k)));
    };
    const march = fit(new Vector2(width * this.renderScale, height * this.renderScale));
    const w = march.x, h = march.y;
    this.rtMarch.setSize(w, h);
    // Accumulation runs at the canvas' real (device-pixel) resolution, within the limit;
    // the resolve pass stretches it to the canvas if it had to be smaller.
    const out = fit(this.renderer.getDrawingBufferSize(new Vector2()));
    if (this.upsample) {
      this.rtAcc[0].setSize(out.x, out.y);
      this.rtAcc[1].setSize(out.x, out.y);
    }
    (this.material.uniforms.uRes.value as Vector2).set(w, h);
    (this.accMaterial.uniforms.uCurSize.value as Vector2).set(w, h);
    (this.accMaterial.uniforms.uOutSize.value as Vector2).copy(out);
    this.accCount = 0;
  }

  setRenderScale(scale: number): void {
    this.renderScale = Math.max(0.2, Math.min(1, scale));
    this.resize(this.cssSize.x, this.cssSize.y);
  }

  /**
   * What changed since last frame: `moving` (camera, time running, or a scene change) makes the
   * accumulation reproject and clamp its history; `reset` (game state change, teleport) drops it.
   */
  private viewChanged(game: Game): { moving: boolean; reset: boolean } {
    const p = game.player;
    const view = [...p.pos.toArray(), ...p.right.toArray(), ...p.forward.toArray(), ...p.normal.toArray(), p.pitch];
    const camChanged = view.length !== this.lastView.length || view.some((v, i) => Math.abs(v - this.lastView[i]) > 1e-6);
    const jumped = this.lastView.length === 0 || Math.hypot(...p.pos.toArray().map((v, i) => v - this.lastView[i])) > 1;
    this.lastView = view;
    const stateChanged = game.state !== this.lastState || game.levelVersion !== this.lastLevel;
    this.lastState = game.state;
    this.lastLevel = game.levelVersion;

    // Things in the world: slow creeping (time is ~frozen) blends in fine, changes like a
    // bullet appearing or an enemy dying or moving need the history clamped, and a creature
    // jumping (more than 0.3 per frame in any coordinate) drops it: clamping can't hide that.
    const scene = [game.bullets.length];
    // Animation phase is scaled down: legs stepping should clamp the history, not drop it.
    for (const e of game.enemies) {
      scene.push(e.alive ? 1 : 0, ...e.pos.toArray(), ...e.normal.toArray(), ...e.fwd.toArray(), e.phase * 0.1);
    }
    const sameShape = scene.length === this.lastScene.length;
    const sceneChanged = !sameShape || scene.some((v, i) => Math.abs(v - this.lastScene[i]) > 0.02);
    const sceneJumped = !sameShape || scene.some((v, i) => i > 0 && Math.abs(v - this.lastScene[i]) > 0.3);
    this.lastScene = scene;

    const timeRuns = game.state !== 'playing' || game.timeScale > 0.1;
    return { moving: camChanged || timeRuns || sceneChanged, reset: stateChanged || jumped || sceneJumped };
  }

  render(game: Game): void {
    const u = this.material.uniforms;
    const s = this.sceneU;
    const p = game.player;
    const eye = p.eye();
    const R = p.right, F = p.forward, N = p.normal;

    const change = this.viewChanged(game);
    if (change.reset) this.accCount = 0;
    this.frameIndex++;
    // Jitter every frame: still frames supersample, moving ones feed temporal antialiasing.
    const jitter = u.uJitter.value as Vector2;
    jitter.set(halton((this.frameIndex % 64) + 1, 2) - 0.5, halton((this.frameIndex % 64) + 1, 3) - 0.5);

    (u.uCamPos.value as Vector4).copy(eye);
    (u.uSliceR.value as Vector4).copy(R);
    (u.uSliceF.value as Vector4).copy(F);
    (u.uSliceN.value as Vector4).copy(N);
    // Camera axes in slice coordinates (right, up, forward): only pitch remains.
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    (u.uCamF3.value as Vector3).set(0, sp, cp);
    (u.uCamU3.value as Vector3).set(0, cp, -sp);
    (u.uLight3.value as Vector3).set(LIGHT.dot(R), LIGHT.dot(UP), LIGHT.dot(F)).normalize();
    const counts = u.uCounts.value as Vector4;
    (u.uMisc.value as Vector4).set(
      game.gameTime,
      game.state === 'playing' ? 1 - game.timeScale : 0,
      game.state === 'dead' ? game.deathFade : 0,
      0,
    );

    // Primitives: keep only those that actually cut our hyperplane, and express
    // each as an affine map from slice coordinates into its local 4D frame.
    let np = 0;
    for (const prim of game.level.prims) {
      if (np >= MAX_PRIMS) break;
      const inv = prim.invRot;
      const dist = this.tA.copy(prim.pos).sub(eye).dot(N);
      const extent = primExtentAlong(prim, this.tN.copy(N).applyMatrix4(inv));
      if (Math.abs(dist) > extent) continue;
      s.uPrimA0.value[np].copy(R).applyMatrix4(inv);
      s.uPrimA1.value[np].copy(UP).applyMatrix4(inv);
      s.uPrimA2.value[np].copy(F).applyMatrix4(inv);
      s.uPrimQ0.value[np].copy(eye).sub(prim.pos).applyMatrix4(inv);
      s.uPrimSize.value[np].copy(prim.size);
      s.uPrimParam.value[np].set(prim.twist[0], prim.twist[1], twistLipschitz(prim), prim.type);
      // Bounding sphere: the 4D ball cut by our hyperplane is a 3D ball.
      const rel = this.tA.copy(prim.pos).sub(eye);
      const rb = primBoundRadius(prim);
      s.uPrimBound.value[np].set(rel.dot(R), rel.dot(UP), rel.dot(F), Math.sqrt(Math.max(0, rb * rb - dist * dist)));
      np++;
    }
    counts.x = np;

    // Enemies (4D): skip anything that's fully gone.
    let n = 0;
    for (const e of game.enemies) {
      if (n >= MAX_ENEMIES) break;
      if (!e.alive && e.dying >= 1) continue;
      // Too far from our slice to be seen or even to glow.
      // (Its shape can reach CREATURE_MAX_R out of its hyperplane's base point along any axis.)
      if (Math.abs(this.tA.copy(e.pos).sub(eye).dot(N)) > CREATURE_MAX_R + BODY.thick + 1.6) continue;
      s.uEnemyPos.value[n].copy(e.pos);
      s.uEnemyNormal.value[n].copy(e.normal);
      s.uEnemyState.value[n].set(e.flash, Math.max(0.001, e.scale), e.seesPlayer && e.alive ? 1 : 0, e.shape);
      s.uEnemyFwd.value[n].set(e.fwd.x, e.phase, e.fwd.z, e.fwd.w);
      n++;
    }
    counts.y = n;

    // Bullets: slice coordinates + offset from our slice; the sign encodes the owner.
    // Trails: the 4D vector back to where the bullet was BULLET_TRAIL.time ago (never behind
    // its muzzle), in the same coordinates with the offset flipped to match |offset|, packed
    // as four snorm8 bytes of BULLET_TRAIL.maxLen (one uint per bullet, four per uvec4).
    const trails = u.uBulletTrail.value as Uint32Array;
    const tm = BULLET_TRAIL.maxLen;
    const snorm8 = (v: number) => Math.round(Math.max(-1, Math.min(1, v / tm)) * 127) & 0xff;
    let b = 0;
    for (const bl of game.bullets) {
      if (b >= MAX_BULLETS) break;
      const rel = this.tA.copy(bl.pos).sub(eye);
      const head = rel.dot(N);
      const trail = this.tT.copy(bl.vel).multiplyScalar(-Math.min(bl.age, BULLET_TRAIL.time));
      if (trail.length() > tm) trail.setLength(tm);
      const tail = head + trail.dot(N);
      // Too far to be seen or to glow: the whole trail on one side, beyond 2.5.
      if (Math.min(Math.abs(head), Math.abs(tail)) > 2.5 && head * tail > 0) continue;
      const off = Math.abs(head);
      const w = bl.owner === 'player' ? off : -(off + 1e-4);
      s.uBullet.value[b].set(rel.dot(R), rel.dot(UP), rel.dot(F), w);
      const side = head < 0 ? -1 : 1;
      trails[b] =
        (snorm8(trail.dot(R)) |
          (snorm8(trail.y) << 8) |
          (snorm8(trail.dot(F)) << 16) |
          (snorm8(side * trail.dot(N)) << 24)) >>>
        0;
      b++;
    }
    counts.z = b;

    const r = this.renderer;
    // 1. raymarch
    r.setRenderTarget(this.rtMarch);
    r.render(this.sceneMarch, this.camera);
    // 2. accumulate at full resolution
    if (this.upsample) {
      const a = this.accMaterial.uniforms;
      const next = this.rtAcc[1 - this.accIndex];
      a.tPrev.value = this.rtAcc[this.accIndex].texture;
      a.tCur.value = this.rtMarch.texture;
      (a.uJitter.value as Vector2).copy(jitter);
      a.uReset.value = this.accCount === 0 ? 1 : 0;
      a.uMoving.value = change.moving ? 1 : 0;
      (a.uEye.value as Vector4).copy(eye);
      (a.uRight.value as Vector4).copy(R);
      (a.uFwd.value as Vector4).copy(F);
      (a.uCamF3.value as Vector3).copy(u.uCamF3.value as Vector3);
      (a.uCamU3.value as Vector3).copy(u.uCamU3.value as Vector3);
      r.setRenderTarget(next);
      r.render(this.sceneAcc, this.camera);
      this.accIndex = 1 - this.accIndex;
      this.outMaterial.uniforms.tInput.value = next.texture;
    } else {
      this.outMaterial.uniforms.tInput.value = this.rtMarch.texture;
    }
    this.accCount++;
    // This frame's camera is the next frame's "previous" one (for reprojection).
    {
      const a = this.accMaterial.uniforms;
      (a.uPrevEye.value as Vector4).copy(eye);
      (a.uPrevRight.value as Vector4).copy(R);
      (a.uPrevFwd.value as Vector4).copy(F);
      (a.uPrevNormal.value as Vector4).copy(N);
      (a.uPrevCamF3.value as Vector3).copy(u.uCamF3.value as Vector3);
      (a.uPrevCamU3.value as Vector3).copy(u.uCamU3.value as Vector3);
    }
    // 3. resolve to the canvas
    r.setRenderTarget(null);
    r.render(this.sceneOut, this.camera);
  }
}
