# Architecture

## The 4D model

- World coordinates are `(x, y, z, w)` as `THREE.Vector4`; `y` is up. `Matrix4` is used as a plain 4D
  linear map (column-major, `applyMatrix4` = matrix × vector).
- Every creature (player, enemies) owns a **hyperplane**: it always contains world up, so its normal is
  horizontal (in XZW). The player's frame is `right`, `forward`, `normal` (+ `UP`), kept orthonormal by
  `orthonormalizeXZW`.
- A creature is a 3D shape inside its hyperplane, **thickened by `BODY.thick` (0.15)** along its own normal
  (player: capsule + head, `bodySDF`; enemies: `creatureSDF` / `creature3D` in `sdf.ts`, `enemyEval` in the
  shader; see enemies.md). Consequences:
  - same slice → full body visible; slice rotated relative to yours → you see a flat glowing cut;
    parallel but offset more than the thickness → invisible (only a halo).
  - bullets fly in their shooter's slice; from a rotated slice they cross yours at a single point.
- The **world geometry is fully 4D** (`level.ts`): hyperspheres, hyperboxes, duocylinders, "pillars"
  (ball in XZW × segment in Y), each with an optional 4D rotation. Only creatures are slice-bound.
- Floor is `y = 0`, everywhere in 4D. Room bounds: |x|, |z| < 14, |w| < 6.

## Files

| File | Role |
|---|---|
| `src/level.ts` | Levels as data: primitives (`Prim`) + enemy spawns + player spawn; `LEVELS` is the ordered list (`Game.loadLevel`) |
| `src/math4d.ts` | 4D helpers: plane rotations, `rotatePair`, `rotateToward`, `sliceAngle` |
| `src/sdf.ts` | CPU distance functions, line of sight, slice culling helpers (`primExtentAlong`, `primBoundRadius`) |
| `src/game.ts` | `Player`, `Enemy`, bullets, time scale, collisions, win/lose |
| `src/post.ts` | Temporal accumulation / TAA (accumulate + resolve) shaders |
| `src/shader.ts` | Raymarching fragment shader, the `Scene` uniform block layout, uniform budget constants |
| `src/render.ts` | Per-frame uniform upload (camera in the default block, per-object arrays in the `Scene` UBO), culling, accumulation passes |
| `src/input.ts`, `src/layout.ts` | Input; actions bound to letters per keyboard layout (QWERTY/AZERTY, L toggles) |
| `src/hud.ts` | On-screen UI: crosshair + menu / death / win screen by default; debug overlay (U: status line, time bar, help, slice compass) |
| `src/main.ts` | Wiring and the frame loop |

## Game loop and time

`main.ts` → `game.update(realDt)`. Player input (movement, mouse look, W movement in the current control
scheme) runs in **real time**; it produces an "activity" value that drives `timeScale` (0.03 when still → 1 when
moving; shooting gives a short boost). Everything else (`simulate`: enemies, bullets) runs on
`realDt * timeScale`. The game freezes while the pointer isn't locked.

Two control schemes for W (`ControlScheme` in `input.ts`, C toggles, remembered in localStorage):

- **lean** (default): no W keys. Right-click + mouse x rotates (right, normal) about the player, so forward
  and the whole crosshair line stay in the slice: whatever you aim at turns into a tilted cut at any distance
  and you don't move. To travel in W you lean θ, sidestep L (W shift L·sin θ, floor used L·cos θ), lean back.
  W travel therefore costs game time and crosses the slices in between; there is no free parallel slide.
  Leaning counts as activity like R/F tilting (0.8 at `TILT_SPEED` or faster). Lean rate is not capped.
- **classic**: Q/E slide along the normal; R/F rotate (forward, normal) and pivot about the point under the
  crosshair (`aimDistance`, ≤ 10 m): the player is shifted along the new normal so that point stays in the
  slice. Its rate is capped so the shift never exceeds the ana/kata speed (far targets tilt slower), otherwise
  tilting would be a fast way to travel in W. The harness bots' `FakeInput` has no `controls` field, so bots
  and `tools/play.sh` use this scheme.

Enemy AI (`updateEnemy`, details in enemies.md): dormant until close or it sees you. **Striders** (placeholder
movement) turn their slice to contain you and align with yours, keep ~5 m and strafe. **Blobs** turn their slice
toward yours at 15°/s and drift toward you inside it. **Sentinels** stand still while their slice sweeps. An enemy
"sees" you when your chest is within its slab and line of sight is clear; it fires within its own slice.

## Rendering pipeline (`render.ts`)

1. **Slice coordinates.** All points the shader evaluates lie in the player's hyperplane, so the shader
   works in 3D `x = (right, up, forward)` relative to the eye. Per frame the CPU:
   - culls primitives that don't cut the hyperplane (exact support-function test),
   - turns each remaining one into an affine map `q = A0·x.x + A1·x.y + A2·x.z + Q0` into its local 4D
     frame, plus a 3D bounding sphere for cheap skipping,
   - converts bullets to (slice xyz, W offset; sign = owner) plus a trail vector (back to where the
     bullet was `BULLET_TRAIL.time` ago, packed as snorm8 into `uBulletTrail`), culls far enemies.
   Enemies are still evaluated in 4D (`toWorld(x)`).
2. **Raymarch** at the canvas' full device-pixel resolution with a sub-pixel jitter, into a render target.
   Always full resolution, moving or not: dynamic resolution / low-res marching with temporal upsampling
   was removed (Dec 2026) because moving looked low-res. Don't bring it back to win frame time.
   Each ray first tests every primitive / enemy / bullet bounding ball once and keeps a bit mask of the
   ones it comes near (with a few pixels of slack so outlines survive); the march only evaluates those.
   Normals are the 4D gradient of the surface that was hit only (`calcNormal4`).
3. **Temporal accumulation + TAA** (`post.ts`): every frame is jittered, and its samples are splatted
   into a float buffer at their jittered positions (Gaussian weight by distance to each output pixel).
   When the view is still, the history is the same pixel, so the image converges to an antialiased one;
   old samples fade over ~32 frames. When the camera moves, time runs or the scene changes, each pixel's
   4D hit point (the raymarch writes the hit distance into alpha) is projected into the previous frame's
   camera and the history read there. It is rejected if the point is not in the previous slice (moving in
   W / rotating the slice) or falls off screen, clamped to the current 3×3 neighbourhood's colours (no
   ghosting of moving creatures) and capped in weight (~10% new frame). Game-state changes, teleports and
   creatures jumping reset it. Pixels where a bullet shows (head, trail core or glow; the raymarch stores
   their distance as −(t + 1)) take no history at all: bullets move, and any history smeared them into
   streaks. Accumulation is the antialiasing: a single-sample frame was tried (Dec 2026) and looked much
   worse (stairsteps, thin outlines breaking into flickering dashes). No FXAA. Without
   `EXT_color_buffer_float`, all of this falls back to a plain copy.
   Both targets are clamped to `MAX_TEXTURE_SIZE` (2048 in hardened Firefox, see constraints.md).
4. **Resolve** (divide by the weight sum) to the canvas.

Look: flat cel shading. Terrain is near-black in two light bands, tinted by W, enemies white in two, distance
fog goes to near-black. Bands blend over a narrow range so their boundaries are antialiased.
Outlines come from the march itself, not a post-process: a "run" is a stretch of steps within 2 px of
one surface; a run the ray leaves again passed a silhouette, and its closest approach (in pixels)
gives an antialiased line. A run that ends by switching to another surface is a contact; its distance
is measured exactly at the hit point (sampled minima came out dashed). Black ink for enemies, light
lines for terrain. No ground grid. The last 8-bit write is dithered (`DITHER_GLSL` in `post.ts`: in the
resolve pass, or in the march shader when there are no float targets), else dark tinted gradients band.

Lighting (Dec 2026): no sun and no shadows (the sun's shadow ray, a second march per pixel, only moved
near-black terrain between two near-black bands). Instead:
- a **headlamp** at the eye, cel shaded in the two bands; on terrain it falls off with distance
  (`LAMP_RANGE`), on creatures it doesn't (they stay white and readable at range);
- **creatures and bullets are point lights**, smooth and added on top like the glows: each creature
  lights surfaces around it in its side's colour (pink ana / blue kata), bullets in their own colour.
  Light goes through walls on purpose: a coloured wash says something is there before you see it.
- **4D normals** (`calcNormal4`: the in-slice tetrahedron + a central difference along the slice
  normal, via `uPrimA3` = the slice normal in each primitive's frame). Creature light uses the full 4D
  direction, so a wall lights from the W side the creature is on; the headlamp only sees the in-slice
  part, so surfaces tilted in W relative to you come out darker and the shading shifts as you turn in W.
  Bullets only keep |offset| from the slice, so their light uses the in-slice direction.

4D cues: terrain (faces and edge lines) and sky tinted by the absolute W of each point (`wHue`: grey at
w = 0, green kata, amber ana, half strength at |w| = 1; not pink/blue, which mean ana/kata relative to
you) as a smooth gradient, so a tilted slice shows as a colour gradient (this replaced W grid lines on
the floor). Cel bands of W were tried (Dec 2026) and rejected: the user wants a smooth gradient. Two
things made the gradient stripe before and must stay fixed: the W is read on the surface (hit point
projected along the normal), not at the march's stopping point, whose shortfall jumps with the step count
(contour stripes, worst at grazing angles); and the ramp `w²/(w²+1)` has no crease (the old
`pow(|w|/4, 0.7)` with a clamp drew lines at w = 0 and |w| = 4). Creatures near but not in your slice glow pink (+W, "ana") /
blue (−W, "kata"), bullets glow along a tapered trail that shows direction and speed even with time frozen; trails are visual
only, never in a distance function, so they can't be hit and don't block sight (the glows are deliberately smooth, not cel shaded); enemy cut faces
hatched.

World: floor y = 0 and ceiling `CEILING_Y` (`sdf.ts`) are analytic planes (no uniforms). `TwistBox` prims rotate their XZ section with Y and/or
W; their distance is scaled down by the twist's Lipschitz bound (`twistLipschitz`).

## HUD slice compass (debug overlay, U)

Top right. x = enemy's signed offset from your slice along your normal (±4), y = angle between their
slice and yours (0° bottom, 90° top), centre band = body thickness. Grey dormant, pink/blue active,
flashing orange = it sees you. It carries no in-slice direction information.
