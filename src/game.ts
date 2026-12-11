import { Vector4 } from 'three';
import { EnemyKind, LEVELS, Level } from './level';
import { UP, dist4, flat, orthonormalizeXZW, rotatePair, rotateToward, sliceAngle, v4 } from './math4d';
import { BODY, BULLET_R, CREATURE, Kind, STRIDER, bodySDF, creatureSDF, lineOfSight, worldGradient, worldSDF } from './sdf';
import { Input } from './input';

export const EYE_HEIGHT = 1.6;

const KIND_SHAPE: Record<EnemyKind, Kind> = { strider: Kind.Strider, blob: Kind.Blob, sentinel: Kind.Sentinel };

export class Player {
  pos: Vector4;
  /** Orthonormal horizontal frame. Together with UP these span the player's hyperplane;
   *  `normal` is perpendicular to it (the direction "into" the 4th dimension). */
  right = v4(1, 0, 0, 0);
  forward = v4(0, 0, 1, 0);
  normal = v4(0, 0, 0, 1);
  pitch = 0;
  cooldown = 0;

  constructor(pos: Vector4) {
    this.pos = pos.clone();
  }

  eye(): Vector4 {
    return this.pos.clone().addScaledVector(UP, EYE_HEIGHT);
  }

  camForward(): Vector4 {
    return this.forward.clone().multiplyScalar(Math.cos(this.pitch)).addScaledVector(UP, Math.sin(this.pitch));
  }

  camUp(): Vector4 {
    return UP.clone().multiplyScalar(Math.cos(this.pitch)).addScaledVector(this.forward, -Math.sin(this.pitch));
  }
}

export class Enemy {
  active = false;
  alive = true;
  /** 0..1 shrink animation after death. */
  dying = 0;
  flash = 0;
  fireTimer: number;
  strafe = Math.random() < 0.5 ? -1 : 1;
  strafeTimer = 1 + Math.random() * 2;
  seesPlayer = false;
  /** Shape index for the renderer and sdf.ts. */
  shape: Kind;
  /** Facing inside its own hyperplane (horizontal, orthogonal to `normal`). */
  fwd: Vector4;
  /** Animation phase; its meaning depends on the kind (see Kind in sdf.ts). */
  phase = 0;

  constructor(
    public kind: EnemyKind,
    public pos: Vector4,
    public normal: Vector4,
  ) {
    this.fireTimer = 1 + Math.random();
    this.shape = KIND_SHAPE[kind];
    // Start facing world -Z (toward the usual spawn side), or X if that is the normal.
    this.fwd = v4(0, 0, -1, 0);
    if (Math.abs(this.fwd.dot(normal)) > 0.95) this.fwd.set(1, 0, 0, 0);
    this.orthoFwd();
  }

  /** Keep `fwd` horizontal, unit and orthogonal to `normal` after the normal moved. */
  orthoFwd(): void {
    flat(this.fwd).addScaledVector(this.normal, -this.fwd.dot(this.normal));
    if (this.fwd.lengthSq() < 1e-8) this.fwd.set(-this.normal.z, 0, this.normal.x, 0);
    this.fwd.normalize();
  }

  eye(): Vector4 {
    return this.pos.clone().addScaledVector(UP, CREATURE[this.shape].eye);
  }

  get scale(): number {
    return 1 - this.dying;
  }
}

export interface Bullet {
  pos: Vector4;
  vel: Vector4;
  owner: 'player' | 'enemy';
  life: number;
  /** Game seconds since it was fired (caps the trail so it never reaches behind the muzzle). */
  age: number;
  /** Normal of the slice it was fired in (player bullets; decides whether a blob's shell stops it). */
  normal?: Vector4;
}

export type GameState = 'playing' | 'dead' | 'won';

const PLAYER_SPEED = 4;
const W_SPEED = 2.5;
const TILT_SPEED = 0.9;
/** Tilt pivots about the aimed point up to this far (m); beyond, about a point this far ahead. */
const TILT_PIVOT_MAX = 10;
const MOUSE_SENS = 0.0022;
/** Lean (right-click + mouse x), rad per mouse count: ~710 counts for 90°. */
const LEAN_SENS = 0.0022;
const PLAYER_BULLET_SPEED = 28;
const ENEMY_BULLET_SPEED = 7;
const ACTIVATE_DIST = 11;
/** Sentinel slice rotation, rad per game second. */
const SENTINEL_SWEEP = 0.5;
/** A bullet kills a blob only when fired from a slice tilted more than this from the blob's (rad). */
const BLOB_MIN_ANGLE = (20 * Math.PI) / 180;
/** How fast a blob turns its slice toward yours (15°/s; the player tilts at up to ~52°/s, slower for far targets). */
const BLOB_TURN = (15 * Math.PI) / 180;

export class Game {
  level!: Level;
  /** Index into `LEVELS`. */
  levelIndex = 0;
  /** Bumped on every level load (the renderer drops its history: the whole world changed). */
  levelVersion = 0;
  player!: Player;
  enemies: Enemy[] = [];
  bullets: Bullet[] = [];
  state: GameState = 'playing';
  /** Current time multiplier (0.03 when still, 1 when moving). */
  timeScale = 0.05;
  gameTime = 0;
  realTime = 0;
  deathFade = 0;
  private boost = 0;

  constructor(levelIndex = 0) {
    this.loadLevel(levelIndex);
  }

  get levelName(): string {
    return LEVELS[this.levelIndex].name;
  }

  /** Build level `index` (clamped to `LEVELS`) and start it. */
  loadLevel(index: number): void {
    this.levelIndex = Math.max(0, Math.min(LEVELS.length - 1, index));
    this.level = LEVELS[this.levelIndex].build();
    this.levelVersion++;
    this.reset();
  }

  reset(): void {
    this.player = new Player(this.level.playerPos);
    this.enemies = this.level.enemies.map((e) => new Enemy(e.kind, e.pos.clone(), e.normal.clone().normalize()));
    this.bullets = [];
    this.state = 'playing';
    this.timeScale = 0.05;
    this.deathFade = 0;
  }

  update(realDt: number, input: Input): void {
    this.realTime += realDt;

    if (this.state !== 'playing') {
      this.deathFade = Math.min(1, this.deathFade + realDt * 2);
      // Let the world settle in slow motion behind the overlay.
      this.simulate(realDt * 0.15);
      if (input.consumeClick() || input.consumeCode('Space')) {
        // Cleared: on to the next level (the last one wraps to the first). Dead: retry.
        if (this.state === 'won') this.loadLevel((this.levelIndex + 1) % LEVELS.length);
        else this.reset();
      }
      return;
    }

    const activity = this.updatePlayer(realDt, input);

    let target = 0.03 + 0.97 * Math.min(1, activity);
    if (this.boost > 0) {
      target = Math.max(target, 0.6);
      this.boost -= realDt;
    }
    const rate = target > this.timeScale ? 14 : 7;
    this.timeScale += (target - this.timeScale) * Math.min(1, realDt * rate);

    this.simulate(realDt * this.timeScale);
  }

  /** Player input runs in real time; returns how much the player is "doing" (drives time). */
  private updatePlayer(dt: number, input: Input): number {
    const p = this.player;

    // Lean scheme: right-click + mouse x leans instead of turning. Bots' FakeInput has no
    // `controls`, so they keep the classic scheme.
    const lean = input.controls === 'lean';
    const { dx, dy } = input.consumeMouse();
    let leanStep = 0;
    if (lean && input.leanHeld) {
      // Turn your right direction toward the normal, about yourself. Forward doesn't move, so the
      // whole crosshair line stays in your slice: what you aim at becomes a tilted cut at any
      // distance, and you don't move. Sidestepping while leaned carries you through W.
      leanStep = dx * LEAN_SENS;
      rotatePair(p.right, p.normal, leanStep);
    } else {
      rotatePair(p.forward, p.right, dx * MOUSE_SENS);
    }
    p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - dy * MOUSE_SENS));

    const move = v4();
    if (input.down('forward')) move.add(p.forward);
    if (input.down('back')) move.sub(p.forward);
    if (input.down('right')) move.add(p.right);
    if (input.down('left')) move.sub(p.right);
    if (move.lengthSq() > 1) move.normalize();
    p.pos.addScaledVector(move, PLAYER_SPEED * dt);

    const wIn = lean ? 0 : (input.down('ana') ? 1 : 0) - (input.down('kata') ? 1 : 0);
    p.pos.addScaledVector(p.normal, wIn * W_SPEED * dt);

    const tiltIn = lean ? 0 : (input.down('tiltUp') ? 1 : 0) - (input.down('tiltDown') ? 1 : 0);
    if (tiltIn !== 0) {
      // Tilt pivots about the point under the crosshair, not about you: shift along the new normal
      // so that point stays in your slice, and you see what you aim at as a tilted cut. The shift
      // never outruns ana/kata (W_SPEED): far targets tilt slower, so tilting is no way to travel.
      const dist = this.aimDistance();
      const pivot = p.eye().addScaledVector(p.camForward(), dist);
      const rate = Math.min(TILT_SPEED, W_SPEED / Math.max(dist, 1e-3));
      rotatePair(p.forward, p.normal, tiltIn * rate * dt);
      p.pos.addScaledVector(p.normal, pivot.sub(p.pos).dot(p.normal));
    }

    orthonormalizeXZW(p.forward, p.right, p.normal);
    this.collide(p.pos, 0.4);

    p.cooldown -= dt * this.timeScale;
    if (input.consumeClick() && p.cooldown <= 0) {
      this.firePlayer();
      p.cooldown = 0.45;
      this.boost = 0.12;
    }

    // Leaning counts like R/F tilting: up to 0.8 at TILT_SPEED or faster.
    const leanActivity = leanStep ? 0.8 * Math.min(1, Math.abs(leanStep) / Math.max(dt, 1e-3) / TILT_SPEED) : 0;
    const mouseMag = leanStep ? Math.abs(dy) : Math.hypot(dx, dy);
    return move.length() + Math.abs(wIn) + Math.abs(tiltIn) * 0.8 + leanActivity + Math.min(0.3, mouseMag * 0.004);
  }

  /** Distance to whatever is under the crosshair (world or enemy), capped at TILT_PIVOT_MAX. */
  private aimDistance(): number {
    const p = this.player;
    const eye = p.eye();
    const dir = p.camForward();
    const q = new Vector4();
    let t = 0;
    for (let i = 0; i < 64 && t < TILT_PIVOT_MAX; i++) {
      q.copy(eye).addScaledVector(dir, t);
      let d = worldSDF(q, this.level.prims, true);
      for (const e of this.enemies) if (e.alive) d = Math.min(d, creatureSDF(q, e));
      if (d < 0.02) break;
      t += d;
    }
    return Math.min(t, TILT_PIVOT_MAX);
  }

  private firePlayer(): void {
    const p = this.player;
    const dir = p.camForward();
    this.bullets.push({
      pos: p.eye().addScaledVector(dir, 0.5).addScaledVector(UP, -0.12),
      vel: dir.multiplyScalar(PLAYER_BULLET_SPEED),
      owner: 'player',
      life: 3,
      age: 0,
      normal: p.normal.clone(),
    });
    // Gunshots wake things up nearby, across W too.
    for (const e of this.enemies) {
      if (e.alive && dist4(e.pos, p.pos) < 10) e.active = true;
    }
  }

  /** Push a creature standing at `feet` out of world geometry (4D, horizontal only). */
  private collide(feet: Vector4, radius: number): void {
    const s = new Vector4();
    const g = new Vector4();
    for (let iter = 0; iter < 3; iter++) {
      for (const h of [0.5, 1.3]) {
        s.copy(feet).addScaledVector(UP, h);
        const d = worldSDF(s, this.level.prims, false) - radius;
        if (d < 0) {
          flat(worldGradient(s, this.level.prims, g));
          if (g.lengthSq() < 1e-12) continue;
          feet.addScaledVector(g.normalize(), -d);
        }
      }
    }
    const b = this.level.bounds;
    feet.x = Math.max(-b.x + radius, Math.min(b.x - radius, feet.x));
    feet.z = Math.max(-b.z + radius, Math.min(b.z - radius, feet.z));
    feet.w = Math.max(-b.w + radius, Math.min(b.w - radius, feet.w));
    feet.y = 0;
  }

  /** Everything that obeys time. */
  private simulate(dt: number): void {
    this.gameTime += dt;
    for (const e of this.enemies) this.updateEnemy(e, dt);
    this.updateBullets(dt);
    if (this.state === 'playing' && this.enemies.every((e) => !e.alive && e.dying >= 1)) {
      this.state = 'won';
    }
  }

  private updateEnemy(e: Enemy, dt: number): void {
    e.flash = Math.max(0, e.flash - dt * 4);
    if (!e.alive) {
      e.dying = Math.min(1, e.dying + dt * 2.5);
      return;
    }
    if (this.state !== 'playing') return;

    if (e.kind === 'blob') e.phase += dt;
    if (e.kind === 'sentinel') {
      // A 4D lighthouse: its slice turns at a fixed rate, forever, whether it has seen you or not.
      // Rotating (normal, fwd) together turns the hyperplane about its side axis.
      rotatePair(e.normal, e.fwd, SENTINEL_SWEEP * dt);
      e.orthoFwd();
      e.phase += SENTINEL_SWEEP * dt;
    }

    const p = this.player;
    const toMe = e.pos.clone().sub(p.pos); // v = c - P
    flat(toMe);
    const dist = toMe.length();

    const eye = e.eye();
    const chest = p.pos.clone().addScaledVector(UP, 1.1);
    const offsetInMySlice = chest.clone().sub(eye).dot(e.normal); // how far the player is from MY hyperplane
    e.seesPlayer =
      Math.abs(offsetInMySlice) < BODY.thick + 0.35 && dist < 20 && lineOfSight(eye, chest, this.level.prims);

    if (!e.active) {
      if (dist < ACTIVATE_DIST || e.seesPlayer) e.active = true;
      else return;
    }

    if (e.kind === 'strider') this.striderMove(e, dt, toMe);
    else if (e.kind === 'blob') this.blobMove(e, dt);
    this.enemyFire(e, dt, eye, chest);
  }

  /**
   * Blob: protects itself by turning its slice to match yours (seen whole, it is immune), but only
   * at BLOB_TURN. You tilt faster than that: tilt away, see its hatched cut, shoot before it catches up.
   * It drifts toward where you are, as seen inside its own slice, and stops ~5 m away.
   */
  private blobMove(e: Enemy, dt: number): void {
    const pn = this.player.normal;
    const target = flat(pn.clone().multiplyScalar(Math.sign(e.normal.dot(pn)) || 1)).normalize();
    rotateToward(e.normal, target, BLOB_TURN * dt);
    e.orthoFwd();

    const to = flat(this.player.pos.clone().sub(e.pos));
    to.addScaledVector(e.normal, -to.dot(e.normal)); // stay in our own hyperplane
    const d = to.length();
    if (d < 1e-4) return;
    to.divideScalar(d);
    rotateToward(e.fwd, to, 1.5 * dt);
    e.orthoFwd();
    const speed = Math.max(-0.8, Math.min(1.0, (d - 5) * 0.5));
    e.pos.addScaledVector(to, speed * dt);
    this.collide(e.pos, 0.42);
    // collide() may push it off its hyperplane slightly; that only moves the slice, not its angle.
  }

  /** Strider (placeholder movement, carried over from the old hunter): aligns with your slice, keeps ~5 m, strafes. */
  private striderMove(e: Enemy, dt: number, toMe: Vector4): void {
    const p = this.player;

    // --- Orient: our hyperplane turns to contain the player and align with their slice. ---
    const vhat = toMe.clone().normalize();
    const base = p.normal.clone().multiplyScalar(Math.sign(e.normal.dot(p.normal)) || 1);
    const targetN = base.addScaledVector(vhat, -base.dot(vhat));
    if (targetN.lengthSq() > 1e-6) {
      rotateToward(e.normal, targetN.normalize(), 0.9 * dt);
    }
    e.orthoFwd();
    // The turret turns toward the player (as seen inside our own hyperplane).
    const aim = vhat.clone().negate().addScaledVector(e.normal, vhat.dot(e.normal));
    if (aim.lengthSq() > 1e-6) {
      rotateToward(e.fwd, aim.normalize(), 2.5 * dt);
      e.orthoFwd();
    }

    // --- Move ---
    const h = toMe.dot(p.normal); // our offset from the player's slice
    const inSlice = toMe.clone().addScaledVector(p.normal, -h);
    const sDist = inSlice.length();
    const sDir = sDist > 1e-4 ? inSlice.divideScalar(sDist) : p.forward.clone().negate();
    // A horizontal in-slice direction perpendicular to sDir (for strafing).
    const a = sDir.dot(p.right), b = sDir.dot(p.forward);
    const perp = p.right.clone().multiplyScalar(-b).addScaledVector(p.forward, a);

    e.strafeTimer -= dt;
    if (e.strafeTimer <= 0) {
      e.strafe *= -1;
      e.strafeTimer = 1.2 + Math.random() * 2;
    }

    const vel = v4()
      .addScaledVector(p.normal, -h * 1.5)
      .addScaledVector(sDir, (5 - sDist) * 0.8)
      .addScaledVector(perp, e.strafe * 0.9);
    if (vel.length() > 2.2) vel.setLength(2.2);
    const before = e.pos.clone();
    e.pos.addScaledVector(flat(vel), dt);
    this.collide(e.pos, 0.42);
    // Gait advances with the distance actually walked, so legs never skate when blocked.
    e.phase += dist4(before, e.pos) / STRIDER.stride;
  }

  /** Shared by every kind: fire along our own slice when we see the player. */
  private enemyFire(e: Enemy, dt: number, eye: Vector4, chest: Vector4): void {
    e.fireTimer -= dt;
    if (e.fireTimer <= 0 && e.seesPlayer) {
      const dir = chest.clone().sub(eye);
      dir.addScaledVector(e.normal, -dir.dot(e.normal)).normalize(); // shots stay in our own slice
      this.bullets.push({
        pos: eye.clone().addScaledVector(dir, 0.6).addScaledVector(UP, -0.2),
        vel: dir.multiplyScalar(ENEMY_BULLET_SPEED),
        owner: 'enemy',
        life: 6,
        age: 0,
      });
      e.fireTimer = e.kind === 'blob' ? 2.4 + Math.random() : 1.4 + Math.random() * 0.8;
    } else if (e.fireTimer <= 0) {
      e.fireTimer = 0.2;
    }
  }

  private updateBullets(dt: number): void {
    const prims = this.level.prims;
    const p = this.player;
    const keep: Bullet[] = [];
    for (const b of this.bullets) {
      const travel = b.vel.length() * dt;
      const steps = Math.max(1, Math.ceil(travel / 0.12));
      let alive = true;
      for (let i = 0; i < steps && alive; i++) {
        b.pos.addScaledVector(b.vel, dt / steps);
        if (worldSDF(b.pos, prims, true) < 0) {
          alive = false;
          break;
        }
        if (b.owner === 'enemy') {
          if (this.state === 'playing' && bodySDF(b.pos, p.pos, p.normal) < BULLET_R) {
            this.state = 'dead';
            alive = false;
          }
        } else {
          for (const e of this.enemies) {
            if (!e.alive || creatureSDF(b.pos, e) >= BULLET_R) continue;
            alive = false;
            // Blob: the shell soaks up bullets fired from (nearly) its own slice, i.e. whenever you
            // see it whole and white. Seen as a hatched cut (your slice tilted > 20°), a hit kills.
            if (e.kind === 'blob' && (!b.normal || sliceAngle(b.normal, e.normal) < BLOB_MIN_ANGLE)) {
              e.flash = 0.35;
              break;
            }
            e.alive = false;
            e.flash = 1;
            break;
          }
        }
      }
      b.life -= dt;
      b.age += dt;
      if (alive && b.life > 0) keep.push(b);
    }
    this.bullets = keep;
  }

  /** Signed distance of a point from the player's hyperplane ("how far in W" from you). */
  sliceOffset(point: Vector4): number {
    return point.clone().sub(this.player.pos).dot(this.player.normal);
  }

  /** Angle of the player's slice relative to the world's untilted slice. */
  tiltDegrees(): number {
    return (sliceAngle(this.player.normal, v4(0, 0, 0, 1)) * 180) / Math.PI;
  }
}
