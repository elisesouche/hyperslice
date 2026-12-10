# hyperslice (superhot4d)

Browser FPS prototype: a 4D world, everyone (player and enemies) is a 3D creature living in its own
hyperplane ("slice"), and time only moves when the player moves. Three.js + TypeScript + Vite,
rendered by raymarching 4D signed distance functions in a fragment shader.

## Commands

NixOS without global Node: prefix with `nix-shell --run '…'` (see `shell.nix`).

- `npm run dev` — play at http://localhost:5173
- `npm run typecheck` / `npm run build` — run both after every change
- `npm run harness` + `tools/shot.sh` — headless render/gameplay checks, see docs/testing.md
- `tools/play.sh start` — play the game yourself from the shell: `look` / `step hold=… turn=… shoot=1` print the
  HUD as text and save a screenshot (open it with the Read tool). Game time only passes inside `step`. After
  editing code, `tools/play.sh stop && tools/play.sh start` so the headless page runs the new build.
  `PLAY_DIR` is only read when the relay starts (default output /tmp/hyperslice-play). See docs/testing.md.
- `tools/playtest.sh` — bot playthrough stats; use it to measure AI / balance changes

## Rules that are easy to break

- **Two copies of the distance functions.** `src/shader.ts` (GPU) and `src/sdf.ts` (CPU: collision,
  hits, line of sight) must stay in sync. Body/bullet constants live in `sdf.ts` and are injected into the shader.
- **Uniform budget ≤ 224 vectors** (`UNIFORM_VECTORS` in `shader.ts`). The user's hardened Firefox enforces
  the WebGL2 minimum; exceeding it = "shader failed to compile". Don't move scene data to textures
  without benchmarking (it was ~2x slower).
- **Keys are bound by letter per layout** (`src/layout.ts`), never by `KeyboardEvent.code` — the user is
  AZERTY and their Firefox spoofs key codes.
- **Verify visually and measure.** Screenshot and benchmark with the harness before claiming a rendering
  change works or is faster. Firefox's reported GPU name is fake under fingerprinting protection.
- Don't use the SUPERHOT name or look in the game itself; the in-game title is "HYPERSLICE".

## Docs

- TODO.md — open work: the enemy AI is a placeholder and the game needs actual level design

- docs/architecture.md — the 4D model, file map, game loop, rendering pipeline
- docs/constraints.md — browser, GPU and keyboard constraints of the user's machine and why the code looks the way it does
- docs/testing.md — harness pages, headless screenshots, benchmarks and reference numbers
- README.md — player-facing: how to run, controls
