# hyperslice (superhot4d)

Browser FPS prototype: a 4D world, everyone (player and enemies) is a 3D creature living in its own
hyperplane ("slice"), and time only moves when the player moves. Three.js + TypeScript + Vite,
rendered by raymarching 4D signed distance functions in a fragment shader.

## Commands

NixOS without global Node: prefix with `nix-shell --run '…'` (see `shell.nix`).

- `npm run dev` — play at http://localhost:5173
- `tools/run.sh` — dev server in the foreground + a Firefox on the NVIDIA GPU in the background; Ctrl-C stops both (for the user)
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
- **Two uniform budgets** (`shader.ts`). The default block holds ≤ 224 vectors (`DEFAULT_UNIFORM_VECTORS`): the
  user's hardened Firefox enforces that WebGL2 minimum, and going over = "shader failed to compile". Per-object arrays
  live in the `Scene` uniform block (UBO, ≤ 1024 vectors = 16 KB, `SCENE_BLOCK_VECTORS`). Its members must be listed
  in the same order in `shader.ts` and the `UniformsGroup` in `render.ts`. Don't move scene data to textures
  without benchmarking (it was ~2x slower).
- **Keys are bound by letter per layout** (`src/layout.ts`), never by `KeyboardEvent.code` — the user is
  AZERTY and their Firefox spoofs key codes.
- **The user playtests.** Don't run playtests, bots, sim checks or the harness unless explicitly asked;
  typecheck + build are enough between requests.
- **Verify visually and measure, but sparingly.** Screenshot and benchmark with the harness before claiming
  a rendering change works or is faster, at milestones only (a feature assembled, a perf claim), not after
  every edit and not as trial-and-error bisection: headless runs cost the user's time and GPU. Typecheck and
  build stay cheap and run after every change. Firefox's reported GPU name is fake under fingerprinting protection.
- **Benchmark on the NVIDIA GPU only** (`NVIDIA=1 tools/shot.sh …`); don't bother with the Intel iGPU.
- **The GPU is shared.** Other Claude sessions often run on this machine at the same time (worktrees, their
  own harness ports). Before benchmarking, check `ps` for other headless firefox / vite runs; concurrent runs
  make timings meaningless (a near-empty shader once measured slower than the full one). Only kill processes
  you started.
- Don't use the SUPERHOT name or look in the game itself; the in-game title is "HYPERSLICE".
- **No Claude memory.** Don't use the auto-memory directory. Anything worth keeping (decisions, design
  notes, user preferences, constraints) goes in files in this repo: this file, TODO.md or docs/.

## Docs

- TODO.md — open work: the enemy AI is a placeholder and the game needs actual level design

- docs/enemies.md — enemy roster (strider, blob, sentinel), their rules, design decisions and ideas;
  docs/bestiary.html is the visual mockup
- docs/architecture.md — the 4D model, file map, game loop, rendering pipeline
- docs/constraints.md — browser, GPU and keyboard constraints of the user's machine and why the code looks the way it does
- docs/testing.md — harness pages, headless screenshots, benchmarks and reference numbers
- README.md — player-facing: how to run, controls
