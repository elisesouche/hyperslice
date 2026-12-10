# TODO

## Enemy AI needs real work

Current behaviour (`Enemy` / `updateEnemy` in `src/game.ts`) is a placeholder:

- Two kinds only, `hunter` and `lurker`, both doing the same steering loop: keep a fixed
  distance (5 / 7 m) and W offset from the player, strafe left/right on a random timer.
- No pathfinding: they push straight at the player and rely on `collide()` to slide along walls,
  so they get stuck on terrain.
- Activation is binary (dormant until close or line of sight), with no searching, no memory of
  where the player was last seen, no reaction to the player's shots or to dead allies.
- Firing is a timer plus line of sight; no leading the target, no varied attack patterns.
- They barely use the 4th dimension tactically: no ducking out of the player's slice to dodge,
  no flanking from ana/kata, no coordination between enemies.

Ideas: per-kind state machines (idle / alert / search / attack / retreat), dodging by changing
W when a player bullet is close, flanking through W, enemies that only fire while out of the
player's slice, last-known-position searching. Measure changes with `tools/playtest.sh`
(bot stats) and by playing with `tools/play.sh`.

## Actual level design

There is one hand-placed test arena (`buildLevel()` in `src/level.ts`): a box with a few
scattered 4D primitives and 6 enemy spawns. We need real levels:

- Several levels with a progression, and a way to load / switch between them.
- Layouts that are designed around the 4D mechanic: obstacles that only exist at some W, paths
  that open when you shift ana/kata, cover that depends on your slice tilt, enemies placed to
  teach the player to look for glows.
- Probably a data format (or at least helpers) so levels are not long lists of raw coordinates.
- Keep the uniform budget in mind (≤ 224 vectors, see CLAUDE.md): levels have a hard cap on
  primitive and enemy counts.
