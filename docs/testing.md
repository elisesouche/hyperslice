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
| `render.html` | Reference views: spawn, walk, w=2.6, tilted slice, twisted walls + ceiling (w=0, w=−3), rotated enemy + bullet, offset enemy (glow), 60° enemy (cut), bullet trails with time frozen (straight ahead and looking down; scene in `bullets.js`); most prims any slice cuts vs. `MAX_PRIMS`; small benchmark |
| `sim.html` | AI activation/firing over 10 s with the player standing still at full speed (player should die ~2.5–3 s); hit tests: aligned enemy dies, enemy offset 1.0 in W survives, 60° rotated enemy dies |
| `bench.html` | Full pipeline frame time at 1080p: spawn, mid-room w=2.6, spawn + 16 bullets, 6 enemies close |
| `playtest.html`, `remote.html` | Scripted bots and the remote-controlled game (see below) |
| `aa.html` | Zoomed crops: single frame vs. 20 still frames accumulated vs. 30 frames of strafing (TAA); a bullet crossing the view with time crawling and while strafing (must stay sharp, no streak) |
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

## Playing the game from a shell (agents)

`tools/play.sh` lets Claude Code (or anyone) play through the real game and renderer, one command at a
time, and see what a player sees. A headless Firefox runs `tools/harness/remote.html`; the relay
`tools/play/server.mjs` (port 5198, no dependencies) passes commands to it.

```sh
tools/play.sh start                        # starts the harness server if needed, the relay and Firefox
tools/play.sh look                         # HUD as text + screenshot path (also /tmp/hyperslice-play/latest.png)
tools/play.sh step hold=forward,kata secs=0.5 turn=20     # hold actions, mouse-turn (deg) over the step
tools/play.sh step aim=527,285 shoot=1     # centre screenshot pixel (x,y) on the crosshair, then fire
tools/play.sh step secs=3 noshot=1         # stand still (time crawls at 3%)
tools/play.sh reset seed=4 / size w=1280 h=720 / debug (true positions: cheating, for diagnosis)
tools/play.sh ui / ui on=1 / ui on=0       # debug overlay (status line, time bar, compass) in screenshots
tools/play.sh stop
```

- Actions: `forward back left right kata ana tiltUp tiltDown` (layout-independent). Steps run at a fixed
  60 fps; game time only advances inside `step`, so thinking between commands is a free pause.
- The text reply is what the debug HUD (U in game) shows, read from game state, always printed: time
  scale, your W / tilt, gun state, the compass (each enemy's W offset, slice angle, distance,
  dormant/active/SEES YOU) and events (kills, enemy shots, death). Find targets in the screenshot and
  aim with `aim=x,y`. A player with the overlay hidden (the default) sees none of this.
- Screenshots are 960×540 by default; each renders the last 10 frames of the step and then settles the
  temporal accumulation (40 still frames), so they look like the player stopping at that moment. Like the
  game's default view they show only the world, the crosshair and the death / win screen;
  `ui on=1` adds the debug overlay.
- Second instance (e.g. a parallel agent): `HARNESS_PORT=5299 RELAY_PORT=5298 PLAY_DIR=/tmp/…`, set
  for every command of that instance.
- Editing harness files makes Vite reload the page, which resets the game.
- Enemy randomness is seeded (`reset seed=N`), so a run can be replayed command for command.

## Scripted bots

`tools/harness/bots.js` has scripted players (`idle`, `turret`, `hunter`, `dodger`) and `run(bot, seed)`,
which plays a seeded run with a fake `Input` and records kills, enemy shots and death forensics (which
enemy fired the killing bullet, whether the shooter and the bullet were visible on screen). Good for
quick balance statistics over many seeds: `tools/playtest.sh ['bots=hunter&n=30']` prints them in
seconds (needs the harness server). `playtest.html?bots=&shots=1&bot=dodger&seed=3` with
`tools/shot.sh` renders frames of one run.

## Per-ray culling (Dec 2026, NVIDIA, `bench.html`, before → after)

Per-ray bounding-ball masks for primitives / enemies / bullets (primary and shadow rays) and normals
from the hit surface only:

| Render scale | spawn | mid-room w=2.6 | + 16 bullets | 6 enemies close |
|---|---|---|---|---|
| 0.5 | 7.0 → 4.7 ms | 7.1 → 5.5 | 6.9 → 4.9 | 7.7 → 6.3 |
| 0.75 | 10.5 → 6.5 | 12.0 → 8.3 | 13.3 → 7.5 | 15.5 → 9.7 |
| 1.0 | 17.5 → 10.8 | 19.5 → 14.0 | 22.5 → 13.2 | 25.4 → 15.8 |

Render scales are gone since (the march always runs at full resolution): compare against the 1.0 row.
These numbers include the sun's shadow rays, which are gone too (headlamp + point lights, no shadows):
take a fresh baseline before comparing.

## Reference numbers (1080p, full pipeline, `bench.html` spawn / mid-room, Dec 2026) — older, from when the
march could run at a fraction of the resolution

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
