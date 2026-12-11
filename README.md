# hyperslice — 4D time-on-move FPS prototype

You are a 3D creature living in a slice (hyperplane) of a 4D world. So are the enemies.
Time only moves when you do.

## Run

```sh
nix-shell            # provides Node (or use any Node >= 20)
npm install
npm run dev          # http://localhost:5173
```

## Controls

| Input | Action |
|---|---|
| WASD (ZQSD on AZERTY) / mouse | move / look inside your slice |
| right-click + mouse left / right | lean your slice into W (your crosshair line stays put). Lean, sidestep, lean back to travel through W |
| C | switch controls: **lean** (default) / **classic** (the two rows below), remembered |
| Q / E (A / E on AZERTY) | classic controls: slide through W (kata / ana) |
| R / F | classic controls: tilt your slice into W, around what you aim at |
| click | shoot (bullets stay in your slice) |
| Esc | pause menu: pick a level there (clearing a level moves on to the next) |
| - / + | maximum render resolution (resolution adapts automatically below it to keep ~60 fps) |
| U | toggle the debug overlay (status line, time bar, slice compass, help) — hidden by default |
| H | toggle the help panel (inside the debug overlay) |
| L | switch keyboard layout (QWERTY / AZERTY), remembered |

## How it works

- `src/level.ts` — levels as data (4D primitives + enemy spawns) and `LEVELS`, the ordered level list.
- `src/shader.ts` — raymarches the 4D distance field along the player's hyperplane, in 3D slice coordinates.
  Uniform budget must stay under 224 vectors (WebGL2 minimum; hardened Firefox enforces it).
- `src/render.ts` — each frame, culls primitives that miss the slice and turns the rest into affine maps slice → 4D;
  then accumulates jittered frames into a full-resolution buffer (temporal upsampling, reprojected while moving).
- `src/layout.ts` — controls are bound to letters per layout (hardened Firefox spoofs physical key codes).
- `src/sdf.ts` — CPU mirror of the shader's distance functions (collision, hits, line of sight). Keep in sync.
- `src/game.ts` — player, enemy AI, bullets, time scale.
- `src/hud.ts` — on-screen UI: by default only a crosshair and the menu / death / win screen; the debug overlay (U) adds the status line, time bar, help and the slice compass (x: offset in W from your slice, y: angle between slices).

Every creature is a 3D body in its own hyperplane, thickened by `BODY.thick` along its normal.
Seeing / hitting something requires its body to intersect your slice:
same slice → full body, rotated slice → flat glowing cross-section, parallel but offset → invisible (only a halo).
Enemy bullets travel in the enemy's slice, so from a rotated slice they cross yours as a brief point.
