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
| `render.html` | Reference views: spawn, walk, w=2.6, tilted slice, twisted walls + ceiling (w=0, w=−3), rotated enemy + bullet, offset enemy (glow), 60° enemy (cut); most prims any slice cuts vs. `MAX_PRIMS`; small benchmark |
| `sim.html` | AI activation/firing over 10 s with the player standing still at full speed (player should die ~2.5–3 s); hit tests: aligned enemy dies, enemy offset 1.0 in W survives, 60° rotated enemy dies |
| `bench.html` | Full pipeline frame time at 1080p for render scales 0.5 / 0.75 / 1 |
| `aa.html` | Zoomed crop: single half-res frame vs. 20 still frames upsampled to full res vs. 30 frames of strafing (TAA) |
| `diag.html` | Text-only pipeline check (usable under `RFP=1`): float-buffer support, `MAX_TEXTURE_SIZE`, render-target completeness incl. a 2560×1440 window, GL errors |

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
- Vite's file watcher here sometimes misses edits (notably `sed -i`/`cp` replacing files) and keeps
  serving the old module. Restart the harness before captures you rely on, and sanity-check that the
  image actually changed.
- Kill only the processes you started (match on your profile dir / port), not every `vite`/`firefox`.

## Reference numbers (1080p, full pipeline, `bench.html` spawn / mid-room, Dec 2026)

After the cel shading + twisted walls + ceiling + temporal upsampling change (previous commit in
parentheses, measured the same day — numbers drift between days, so compare against a fresh baseline
from a `git worktree` of the old commit rather than this table):

| Render scale | Intel Iris Xe | NVIDIA RTX 2000 Ada |
|---|---|---|
| 0.5 | ~18 ms (14) | ~6–7 ms (5–6) |
| 0.75 | ~32–36 ms (26–28) | ~11–13 ms (9–10) |
| 1.0 | ~54–59 ms (43–48) | ~18–20 ms (14–15) |

Shader compile on first frame takes ~0.2–1.8 s. Reported `MAX_FRAGMENT_UNIFORM_VECTORS`: Intel 4096,
NVIDIA 1024, hardened Firefox 224.
