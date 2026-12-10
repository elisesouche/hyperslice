# Testing and verification

There are no unit tests yet. Verification = typecheck/build + the harness pages captured with headless
Firefox. Do this for every rendering or gameplay change, and look at the images.

## Basics

```sh
nix-shell --run 'npm run typecheck && npm run build'
```

## Harness (`tools/harness/`)

Plain pages that import the game modules directly (`../../src/*.ts`), run something, and write the
results into the DOM. Start with `nix-shell --run 'npm run harness'` (port 5199), then:

| Page | What it checks |
|---|---|
| `render.html` | Reference views: spawn, walk, w=2.6, tilted slice, rotated enemy + bullet, offset enemy (halo), 60° enemy (cut); small benchmark |
| `sim.html` | AI activation/firing over 10 s with the player standing still at full speed (player should die ~2.5 s); hit tests: aligned enemy dies, enemy offset 1.0 in W survives, 60° rotated enemy dies |
| `bench.html` | Full pipeline frame time at 1080p for render scales 0.5 / 0.75 / 1 |
| `aa.html` | Zoomed crop: single frame (FXAA) vs. accumulated supersampling |

Capture with:

```sh
tools/shot.sh http://localhost:5199/render.html /tmp/…/render.png 1300x1640
NVIDIA=1 tools/shot.sh http://localhost:5199/bench.html out.png 700x260   # NVIDIA GPU
RFP=1 tools/shot.sh http://localhost:5199/render.html out.png             # hardened limits (logs only)
```

Gotchas:
- Headless `--screenshot` does **not** capture WebGL canvases. Pages copy frames via `toDataURL()`
  right after rendering into `<img>`/2D canvases.
- The first Firefox run sometimes exits without writing the file; `shot.sh` retries.
- Under `RFP=1` images are randomized noise; use it to confirm the shader compiles
  (`MAX_FRAGMENT_UNIFORM_VECTORS=224` in the log, no `SHADER ERROR`).
- Harness renders consecutive test views without camera motion; accumulation can blend them if a test
  only changes the scene subtly. `render()` resets on bullet count / enemy jumps, but keep it in mind.
- Kill only the processes you started (match on your profile dir / port), not every `vite`/`firefox`.

## Reference numbers (1080p, full pipeline, Dec 2026)

| Render scale | Intel Iris Xe | NVIDIA RTX 2000 Ada |
|---|---|---|
| 0.5 | ~13 ms | ~4 ms |
| 0.75 | ~25 ms | ~7 ms |
| 1.0 | ~45 ms | ~10 ms |

Shader compile on first frame takes ~0.2–1.8 s. Reported `MAX_FRAGMENT_UNIFORM_VECTORS`: Intel 4096,
NVIDIA 1024, hardened Firefox 224.
