// Bullets placed in front of the player for render checks and benchmarks (render.html, bench.html).
// Positions/velocities are built from the player's frame, so they land in view wherever the spawn is.
const ENEMY_SPEED = 7, PLAYER_SPEED = 28;

export function bulletScene(game, kind) {
  const p = game.player;
  const eye = p.eye();
  const R = p.right.clone(), F = p.forward.clone(), N = p.normal.clone(), U = R.clone().set(0, 1, 0, 0);
  const at = (r, u, f, n = 0) => eye.clone().addScaledVector(R, r).addScaledVector(U, u).addScaledVector(F, f).addScaledVector(N, n);
  const dir = (r, u, f, n = 0) => R.clone().multiplyScalar(r).addScaledVector(U, u).addScaledVector(F, f).addScaledVector(N, n).normalize();
  const add = (pos, d, speed, owner, age = 1) => game.bullets.push({ pos, vel: d.multiplyScalar(speed), owner, life: 5, age });
  game.bullets = [];
  if (kind === 'showcase') {
    add(at(-0.6, 0.1, 5), dir(1, 0, 0), ENEMY_SPEED, 'enemy');            // crossing left to right
    add(at(1.6, -0.3, 4), dir(-0.5, 0.05, -1), ENEMY_SPEED, 'enemy');     // coming at us, slightly left
    add(at(-1.2, -0.4, 9), dir(-0.1, 0, 1), PLAYER_SPEED, 'player');      // ours, flying away
    add(at(0.9, 0.6, 6), dir(-1, -0.2, 0), ENEMY_SPEED, 'enemy', 0.03);   // just fired: short trail
    add(at(-2.2, 0.5, 6), dir(0, 0, -1), ENEMY_SPEED, 'enemy');           // 0.3 off our slice: glow only
    game.bullets[game.bullets.length - 1].pos.addScaledVector(N, 0.3);
    add(at(2.4, 0.2, 7, 0.05), dir(-0.7, 0, 0, 0.7), ENEMY_SPEED, 'enemy'); // rotated slice: trail leaves ours
  } else {
    // 16 bullets spread over the view (benchmark load).
    for (let k = 0; k < 16; k++) {
      const r = ((k % 4) - 1.5) * 1.3, u = ((k >> 2) - 1.5) * 0.45;
      add(at(r, u, 5 + (k % 3)), dir(k % 2 ? 1 : -1, 0.1, k % 3 - 1), k % 5 ? ENEMY_SPEED : PLAYER_SPEED, k % 5 ? 'enemy' : 'player');
    }
  }
}
