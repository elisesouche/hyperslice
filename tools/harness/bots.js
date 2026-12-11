// Scripted players for playtesting. They drive the real Game.update() through a fake Input
// at a fixed 60 Hz step, so a run is deterministic for a given seed (Math.random is replaced).
// Used by playtest.html; import it from new harness pages to script other scenarios.
import { Game } from '../../src/game.ts';
import { BODY, BULLET_R, bodySDF, creatureSDF, lineOfSight } from '../../src/sdf.ts';
import { UP, dist4, sliceAngle } from '../../src/math4d.ts';

/** Mouse sensitivity used by game.ts (radians per mouse count). */
export const SENS = 0.0022;
export const DT = 1 / 60;

/** Deterministic PRNG (mulberry32). */
export function seeded(s) {
  return () => {
    s |= 0; s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stand-in for src/input.ts: bots set `held` (actions), `click`, `dx`/`dy` (mouse counts). */
export class FakeInput {
  held = new Set(); click = false; dx = 0; dy = 0;
  down(a) { return this.held.has(a); }
  consumeClick() { const c = this.click; this.click = false; return c; }
  consumeCode() { return false; }
  consumeMouse() { const r = { dx: this.dx, dy: this.dy }; this.dx = this.dy = 0; return r; }
}

/**
 * Can the player see/hit enemy `e` right now? Searches a small grid of points of the player's
 * slice around the enemy for one inside its body. Returns the best point, whether it is in the
 * slice, line of sight from the player's eye, and the enemy's signed W offset `h` from the slice.
 */
export function visiblePoint(game, e) {
  const p = game.player;
  const h = e.pos.clone().sub(p.pos).dot(p.normal);
  const base = e.pos.clone().addScaledVector(p.normal, -h);
  let best = Infinity, pt = null;
  for (const y of [0.7, 1.1, 1.5, 1.78]) for (const a of [-0.4, 0, 0.4]) for (const b of [-0.4, 0, 0.4]) {
    const q = base.clone().addScaledVector(UP, y).addScaledVector(p.right, a).addScaledVector(p.forward, b);
    const d = creatureSDF(q, e);
    if (d < best) { best = d; pt = q; }
  }
  const inSlice = best < -0.02;
  return { inSlice, los: inSlice && lineOfSight(p.eye(), pt, game.level.prims), pt, h };
}

/** Is a 4D point inside the camera's view (horizontal FOV ~ 90°, generous)? */
export function onScreen(game, pt) {
  const p = game.player, d = pt.clone().sub(p.eye());
  const f = d.dot(p.camForward());
  return f > 0 && Math.abs(d.dot(p.right)) < f * 1.2 && Math.abs(d.dot(p.camUp())) < f * 0.7;
}

/** Turn toward `pt` at most `maxRate` rad/s; returns the remaining aim error (rad). */
export function aimAt(p, input, pt, maxRate, dt = DT) {
  const d = pt.clone().sub(p.eye());
  const fr = d.dot(p.forward), rr = d.dot(p.right);
  const yawErr = Math.atan2(rr, fr);
  const pitchErr = Math.atan2(d.y, Math.hypot(fr, rr)) - p.pitch;
  const lim = maxRate * dt;
  input.dx = Math.max(-lim, Math.min(lim, yawErr)) / SENS;
  input.dy = -Math.max(-lim, Math.min(lim, pitchErr)) / SENS;
  return Math.hypot(yawErr, pitchErr);
}

/**
 * Strategies: (game, input, st) => void, called every frame before game.update().
 * `st` is per-run scratch state (st.frame is the frame counter).
 */
export const BOTS = {
  /** Never touches anything. */
  idle() {},

  /** Turns and shoots at whatever is in its slice; never moves. */
  turret(game, input) {
    const p = game.player; input.held.clear();
    let tgt = null, best = Infinity;
    for (const e of game.enemies) {
      if (!e.alive) continue;
      const v = visiblePoint(game, e);
      if (v.los && dist4(v.pt, p.eye()) < best) { best = dist4(v.pt, p.eye()); tgt = v; }
    }
    if (tgt && aimAt(p, input, tgt.pt, 5) < 0.03 && p.cooldown <= 0) input.click = true;
  },

  /** Picks something shootable (else the nearest enemy), slides in W to its slice, turns, walks, shoots. */
  hunter(game, input, st, opts = {}) {
    const p = game.player; input.held.clear();
    const alive = game.enemies.filter((e) => e.alive);
    if (!alive.length) return;
    let tgt = null, tv = null, best = Infinity;
    for (const e of alive) {
      const v = visiblePoint(game, e);
      const score = dist4(e.pos, p.pos) - (v.los ? 100 : 0);
      if (score < best) { best = score; tgt = e; tv = v; }
    }
    if (tv.h > 0.05) input.held.add('ana'); else if (tv.h < -0.05) input.held.add('kata');
    const chest = tgt.pos.clone().addScaledVector(p.normal, -tv.h).addScaledVector(UP, 1.2);
    const err = aimAt(p, input, tv.inSlice ? tv.pt : chest, 5);
    if (tv.los && err < 0.03 && p.cooldown <= 0) input.click = true;
    if (!tv.los && err < 0.5 && dist4(tgt.pos, p.pos) > 3) input.held.add('forward');
    if (opts.dodge && game.enemies.some((e) => e.alive && e.seesPlayer)) {
      input.held.add(((st.frame / 50) | 0) % 2 ? 'left' : 'right');
    }
    // Walking but not getting anywhere for 1 s: sidestep, and count it.
    (st.posHist ??= []).push(p.pos.clone());
    if (st.posHist.length > 60) st.posHist.shift();
    if (input.held.has('forward') && st.posHist.length === 60 && dist4(st.posHist[0], p.pos) < 0.5) {
      st.stuck++; st.stuckAt.push(p.pos.clone()); input.held.add('right');
    }
  },
};
/** Hunter that strafes back and forth whenever an enemy sees it. */
BOTS.dodger = (g, i, s) => BOTS.hunter(g, i, s, { dodge: true });

/**
 * Play one run. Returns { game, st } where st has stats and `events` (kills, enemy shots,
 * death forensics). `onFrame(game, st)` is called after every update (e.g. to render frames).
 */
export function run(bot, seed, { maxReal = 120, onFrame } = {}) {
  Math.random = seeded(seed);
  const game = new Game(1 /* arena: reference views and numbers are for it */);
  const input = new FakeInput();
  const st = { frame: 0, stuck: 0, stuckAt: [], shots: 0, enemyShots: 0, visFrames: 0, timeSum: 0, events: [], death: null };
  const fmt = (v) => `(${v.x.toFixed(1)},${v.z.toFixed(1)},w${v.w.toFixed(1)})`;
  let nextId = 0;
  while (game.state === 'playing' && game.realTime < maxReal) {
    (typeof bot === 'function' ? bot : BOTS[bot])(game, input, st);
    if (input.click) st.shots++;
    const before = new Set(game.bullets);
    game.update(DT, input);
    st.frame++; st.timeSum += game.timeScale;

    // Tag new enemy bullets with their shooter and whether the player could see that shooter.
    for (const b of game.bullets) {
      if (before.has(b) || b.owner !== 'enemy') continue;
      let src = 0, sd = Infinity;
      game.enemies.forEach((e, i) => { const d = dist4(e.eye(), b.pos); if (d < sd) { sd = d; src = i; } });
      const e = game.enemies[src], v = visiblePoint(game, e);
      b._id = nextId++; b._src = src; b._t = game.realTime; b._seen = 0; b._frames = 0;
      b._shooterVisible = v.los && onScreen(game, v.pt);
      b._angle = (sliceAngle(e.normal, game.player.normal) * 180) / Math.PI;
      st.enemyShots++;
    }
    // Was each enemy bullet ever visible: within its radius of the slice and on screen?
    for (const b of game.bullets) {
      if (b.owner !== 'enemy') continue;
      b._frames++;
      if (Math.abs(game.sliceOffset(b.pos)) < BULLET_R && onScreen(game, b.pos)) b._seen++;
    }
    if (game.enemies.some((e) => e.alive && visiblePoint(game, e).los)) st.visFrames++;
    game.enemies.forEach((e, i) => {
      if (!e.alive && !e._logged) { e._logged = 1; st.events.push(`kill #${i} ${e.kind} @${game.realTime.toFixed(1)}s`); }
    });

    if (game.state === 'dead') {
      // The killing bullet is the enemy bullet that disappeared closest to the player.
      let kb = null, kd = Infinity;
      for (const b of before) {
        if (b.owner !== 'enemy' || game.bullets.includes(b)) continue;
        const d = bodySDF(b.pos, game.player.pos, game.player.normal);
        if (d < kd) { kd = d; kb = b; }
      }
      const e = kb && game.enemies[kb._src];
      st.death = kb
        ? `shot by #${kb._src} ${e.kind} (fired ${(game.realTime - kb._t).toFixed(1)}s real earlier, ` +
          `shooter visible when firing: ${kb._shooterVisible}, slice angle ${kb._angle.toFixed(0)}°, ` +
          `bullet visible ${kb._seen}/${kb._frames} frames) player at ${fmt(game.player.pos)}`
        : 'unknown';
    }
    onFrame?.(game, st);
  }
  // Let the last death animation finish so the game can declare the win.
  for (let i = 0; i < 60 && game.state === 'playing' && game.enemies.every((e) => !e.alive); i++) game.update(DT, input);
  st.stuckSpots = [...new Set(st.stuckAt.map((v) => `(${v.x.toFixed(0)},${v.z.toFixed(0)},w${v.w.toFixed(0)})`))];
  return { game, st };
}

/** One-line summary of a run. */
export function describe(seed, { game, st }) {
  const k = game.enemies.filter((e) => !e.alive).length;
  return `seed ${String(seed).padStart(2)}: ${game.state.padEnd(7)} real ${game.realTime.toFixed(1).padStart(5)}s ` +
    `game ${game.gameTime.toFixed(1).padStart(4)}s kills ${k}/${game.enemies.length} shots ${st.shots} ` +
    `enemyShots ${st.enemyShots} enemyVisible ${((100 * st.visFrames) / st.frame).toFixed(0)}% ` +
    `avgTimeScale ${(st.timeSum / st.frame).toFixed(2)} stuck ${(st.stuck / 60).toFixed(1)}s` +
    (st.stuckSpots.length ? ` at ${st.stuckSpots.slice(0, 4).join(' ')}` : '') +
    `\n    ${st.events.join(', ')}` + (st.death ? `\n    DEATH: ${st.death}` : '');
}
