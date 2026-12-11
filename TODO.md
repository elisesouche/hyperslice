# TODO

## Direction

Hyperslice is a puzzle game that plays like a shooter. You plan your moves, replay a level several
times to find out where enemies are and what they do, and work out a strategy. Time only passes
when you move, so every step through W is a decision.

Principles:

- **The player remembers, not the game.** No ghosts of enemies spotted or of previous routes
  between attempts. Finding things out and keeping them in mind is the puzzle.
- **Each death should teach something.** Most information should be visible to a careful player
  (halos, cross-sections, bullets about to cross into your slice). Dying confirms a suspicion; it
  shouldn't be the only way to learn.
- **Predictable enough, not strictly deterministic.** An enemy's rule is the same on every attempt
  (spawn, pattern, what it reacts to). Small variations in timing are fine and stop players from
  just replaying memorised inputs.
- **No artificial limits on controls.** W and tilt stay free; the level geometry decides which
  moves make sense (see below).

## Enemies: learnable patterns instead of AI

Roster and current rules: docs/enemies.md (strider, blob, sentinel). The blob and sentinel follow a
learnable rule; the strider still moves like the old placeholder (keeps a fixed distance, strafes on a
random timer).
They activate only when close or when they can see you, and dormant ones can be shot from range
without reacting. They get stuck on terrain (no pathfinding, only `collide()` sliding).

Replace it with enemy kinds that each follow one clear rule the player can learn:

- Patterns, not general-purpose AI, e.g. a lurker that slides 2 W ana whenever you fire, a
  sniper that only fires from a slice tilted 30° from yours, a patroller on a fixed 4D route
  (including movement in W over time).
- Reacting to the player is fine as long as the same situation gets the same response.
- Fewer enemies per level, each placed for a reason.
- Remove the random strafe timer; keep any leftover randomness small and readable.
- Dormant enemies must not be free kills, unless a level is built around that.
- Make enemy behaviour independent of frame rate (fixed simulation step) so a level plays the
  same on the Iris Xe and on the NVIDIA card.

## Levels

There is one hand-placed test arena (`buildArena()` in `src/level.ts`): a box with a few
scattered 4D primitives and 6 enemy spawns. `LEVELS` (same file) lists the levels in order; the
pause menu (Esc) has a button per level and clearing one loads the next. Level 1 is `buildDemo()`
(four beats: a strider in your slice, a gate whose doorway slides with W, a sweeping sentinel, a
blob next to a W-twisting ribbon plus a strider hidden kata); the rest are still the arena. We need real levels:

- Short levels (roughly 10–30 s of game time, 2–5 enemies), one or two ideas each.
- Geometry decides where W and tilt can take you: obstacles that only exist at some W, paths that
  open when you shift ana/kata, tilt directions that run into walls or into unavoidable
  environmental dangers, cover that depends on your tilt.
- Blocked or dangerous directions must be readable *before* you commit to them, e.g. a glow or
  cross-section that shows up as you approach.
- A data format (or at least helpers) so levels are not long lists of raw coordinates.
- Levels have hard caps: `MAX_PRIMS` (48 cutting any one slice), `MAX_ENEMIES` (12), `MAX_BULLETS` (32)
  in `shader.ts`. The `Scene` uniform block has room for more (see CLAUDE.md), but each step up costs a little
  frame time on the Iris Xe.

### First levels (tutorial sequence)

1. One enemy in your slice: shoot it; time only moves when you move.
2. An enemy offset in W, visible only as a halo: slide ana/kata to reach it.
3. A bullet coming at you: dodge it by leaving its slice through W.
4. A tilted enemy you only see in cross-section, and a level where tilt runs into blocked
   directions.

## Retry loop

- Instant restart on a single key, with no fade and no menu.
- A short replay after death, shown once: who shot you, the bullet's path, and where it crossed
  into your slice. The bot forensics in `tools/harness/bots.js` already compute most of this.
  Nothing from it carries over into the next attempt.
- Warn about bullets that are about to cross into your slice, not only those already in it.
- Maybe scoring that rewards planning (moves / game time / limited ammo, par values) to give a
  reason to replay a level you've already beaten.

## Tooling

- Use `tools/playtest.sh` to check levels statistically: a bot that follows the intended plan
  should succeed on most seeds, and naive bots should fail.
- Keep playing levels with `tools/play.sh` to judge whether deaths teach something.
