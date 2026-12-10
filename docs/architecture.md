# Architecture

## The 4D model

- World coordinates are `(x, y, z, w)` as `THREE.Vector4`; `y` is up. `Matrix4` is used as a plain 4D
  linear map (column-major, `applyMatrix4` = matrix × vector).
- Every creature (player, enemies) owns a **hyperplane**: it always contains world up, so its normal is
  horizontal (in XZW). The player's frame is `right`, `forward`, `normal` (+ `UP`), kept orthonormal by
  `orthonormalizeXZW`.
- A creature's body is a 3D capsule + head inside its hyperplane, **thickened by `BODY.thick` (0.15)**
  along its own normal (`bodySDF` in `sdf.ts`, `enemyParts` in the shader). Consequences:
  - same slice → full body visible; slice rotated relative to yours → you see a flat glowing cut;
    parallel but offset more than the thickness → invisible (only a halo).
  - bullets fly in their shooter's slice; from a rotated slice they cross yours at a single point.
- The **world geometry is fully 4D** (`level.ts`): hyperspheres, hyperboxes, duocylinders, "pillars"
  (ball in XZW × segment in Y), each with an optional 4D rotation. Only creatures are slice-bound.
- Floor is `y = 0`, everywhere in 4D. Room bounds: |x|, |z| < 14, |w| < 6.

## Files

| File | Role |
|---|---|
| `src/level.ts` | Level as data: primitives (`Prim`) + enemy spawns + player spawn |
| `src/math4d.ts` | 4D helpers: plane rotations, `rotatePair`, `rotateToward`, `sliceAngle` |
| `src/sdf.ts` | CPU distance functions, line of sight, slice culling helpers (`primExtentAlong`, `primBoundRadius`) |
| `src/game.ts` | `Player`, `Enemy`, bullets, time scale, collisions, win/lose |
| `src/shader.ts` | Raymarching fragment shader + uniform budget constants |
| `src/render.ts` | Per-frame uniform upload, culling, accumulation + FXAA passes |
| `src/post.ts` | Accumulation and FXAA shaders |
| `src/dynres.ts` | Dynamic resolution (frame-time driven, capped by the player's max) |
| `src/input.ts`, `src/layout.ts` | Input; actions bound to letters per keyboard layout (QWERTY/AZERTY, L toggles) |
| `src/hud.ts` | HUD, help text, slice compass |
| `src/main.ts` | Wiring and the frame loop |

## Game loop and time

`main.ts` → `game.update(realDt)`. Player input (movement, W-slide Q/E, slice tilt R/F, mouse look)
runs in **real time**; it produces an "activity" value that drives `timeScale` (0.03 when still → 1 when
moving; shooting gives a short boost). Everything else (`simulate`: enemies, bullets) runs on
`realDt * timeScale`. The game freezes while the pointer isn't locked.

Enemy AI (`updateEnemy`): dormant until close or it sees you. Both kinds rotate their normal so their
hyperplane contains the player. **Hunters** also align with the player's slice and close in;
**lurkers** keep ±0.9 offset from your slice so they see you while staying (nearly) invisible. An enemy
"sees" you when your chest is within its slab and line of sight is clear; it fires within its own slice.

## Rendering pipeline (`render.ts`)

1. **Slice coordinates.** All points the shader evaluates lie in the player's hyperplane, so the shader
   works in 3D `x = (right, up, forward)` relative to the eye. Per frame the CPU:
   - culls primitives that don't cut the hyperplane (exact support-function test),
   - turns each remaining one into an affine map `q = A0·x.x + A1·x.y + A2·x.z + Q0` into its local 4D
     frame, plus a 3D bounding sphere for cheap skipping,
   - converts bullets to (slice xyz, W offset; sign = owner), culls far enemies.
   Enemies are still evaluated in 4D (`toWorld(x)`).
2. **Raymarch** at `renderScale` × CSS resolution with a sub-pixel jitter, into a render target.
3. **Accumulate**: while the view and scene are still (common: time is frozen when you don't move),
   jittered frames average into a supersampled image (up to 16 frames, then a moving average). Any camera
   change, fast time, or sudden scene change (bullet count, enemy jump/death) restarts it.
4. **FXAA + bilinear upscale** to the canvas; FXAA fades out as accumulation converges.

Shading cues: floor/world tinted by absolute W (`wHue`), W grid lines appear only when the slice is
tilted, enemy halos pink (+W, "ana") / blue (−W, "kata"), enemy cut faces hatched.

## HUD slice compass

Top right. x = enemy's signed offset from your slice along your normal (±4), y = angle between their
slice and yours (0° bottom, 90° top), centre band = body thickness. Grey dormant, pink/blue active,
flashing orange = it sees you. It carries no in-slice direction information.
