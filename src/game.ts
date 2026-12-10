import { Vector4 } from 'three';
import { EnemyKind, Level, buildLevel } from './level';
import { UP, dist4, flat, orthonormalizeXZW, rotatePair, rotateToward, sliceAngle, v4 } from './math4d';
import { BODY, BULLET_R, bodySDF, lineOfSight, worldGradient, worldSDF } from './sdf';
import { Input } from './input';

export const EYE_HEIGHT = 1.6;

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
  /** Lurkers keep this signed offset from the player's slice. */
  lurkOffset: number;
  seesPlayer = false;

  constructor(
    public kind: EnemyKind,
    public pos: Vector4,
    public normal: Vector4,
  ) {
    this.fireTimer = 1 + Math.random();
    this.lurkOffset = Math.random() < 0.5 ? -0.9 : 0.9;
  }

  eye(): Vector4 {
    return this.pos.clone().addScaledVector(UP, EYE_HEIGHT);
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
}

export type GameState = 'playing' | 'dead' | 'won';

const PLAYER_SPEED = 4;
const W_SPEED = 2.5;
const TILT_SPEED = 0.9;
const MOUSE_SENS = 0.0022;
const PLAYER_BULLET_SPEED = 28;
const ENEMY_BULLET_SPEED = 7;
const ACTIVATE_DIST = 11;

export class Game {
  level: Level;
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

  constructor() {
    this.level = buildLevel();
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
      if (input.consumeClick() || input.consumeCode('Space')) this.reset();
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

    const { dx, dy } = input.consumeMouse();
    rotatePair(p.forward, p.right, dx * MOUSE_SENS);
    p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - dy * MOUSE_SENS));

    const move = v4();
    if (input.down('forward')) move.add(p.forward);
    if (input.down('back')) move.sub(p.forward);
    if (input.down('right')) move.add(p.right);
    if (input.down('left')) move.sub(p.right);
    if (move.lengthSq() > 1) move.normalize();
    p.pos.addScaledVector(move, PLAYER_SPEED * dt);

    const wIn = (input.down('ana') ? 1 : 0) - (input.down('kata') ? 1 : 0);
    p.pos.addScaledVector(p.normal, wIn * W_SPEED * dt);

    const tiltIn = (input.down('tiltUp') ? 1 : 0) - (input.down('tiltDown') ? 1 : 0);
    rotatePair(p.forward, p.normal, tiltIn * TILT_SPEED * dt);

    orthonormalizeXZW(p.forward, p.right, p.normal);
    this.collide(p.pos, 0.4);

    p.cooldown -= dt * this.timeScale;
    if (input.consumeClick() && p.cooldown <= 0) {
      this.firePlayer();
      p.cooldown = 0.45;
      this.boost = 0.12;
    }

    const mouseMag = Math.hypot(dx, dy);
    return move.length() + Math.abs(wIn) + Math.abs(tiltIn) * 0.8 + Math.min(0.3, mouseMag * 0.004);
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

    // --- Orient: make our hyperplane contain the player. ---
    // Hunters additionally align with the player's slice (so they become fully visible);
    // lurkers rotate only as much as needed, staying a sliver or invisible.
    const vhat = toMe.clone().normalize();
    const base =
      e.kind === 'hunter' ? p.normal.clone().multiplyScalar(Math.sign(e.normal.dot(p.normal)) || 1) : e.normal.clone();
    const targetN = base.addScaledVector(vhat, -base.dot(vhat));
    if (targetN.lengthSq() > 1e-6) {
      rotateToward(e.normal, targetN.normalize(), (e.kind === 'hunter' ? 0.9 : 1.4) * dt);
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

    const targetH = e.kind === 'hunter' ? 0 : e.lurkOffset;
    const desired = e.kind === 'hunter' ? 5 : 7;
    const vel = v4()
      .addScaledVector(p.normal, (targetH - h) * 1.5)
      .addScaledVector(sDir, (desired - sDist) * 0.8)
      .addScaledVector(perp, e.strafe * 0.9);
    const maxSpeed = e.kind === 'hunter' ? 2.2 : 1.6;
    if (vel.length() > maxSpeed) vel.setLength(maxSpeed);
    e.pos.addScaledVector(flat(vel), dt);
    this.collide(e.pos, 0.42);

    // --- Fire ---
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
      e.fireTimer = e.kind === 'hunter' ? 1.4 + Math.random() * 0.8 : 2.4 + Math.random();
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
            if (e.alive && bodySDF(b.pos, e.pos, e.normal) < BULLET_R) {
              e.alive = false;
              e.flash = 1;
              alive = false;
              break;
            }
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
