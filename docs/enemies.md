# Enemies

Design notes and decisions for the enemy roster. Visual mockup of the candidates (live WebGL, open in a
browser): [bestiary.html](bestiary.html). The mockup is a 3D stand-in for the engine, and also shows
two candidates we did not keep (chain, kite).

## Roster (chosen Dec 2026)

| Kind | Look | Rule (what the player learns) | Status |
|---|---|---|---|
| **Strider** | Little robot: puck body on four procedurally stepped legs (2-bone IK), orange turret | The turret points where it will fire; legs step only when game time runs | Shape done; movement is still the old placeholder "hunter" (aligns with your slice, keeps ~5 m, strafes) |
| **Blob** | Metaball shell around an orange core | Seen whole (your slice within 20° of its own), the shell absorbs every shot. Seen as a hatched cut (you tilted more than 20°), a hit kills. It turns its slice toward yours at 15°/s, with classic R/F you tilt at up to ~52°/s (~29°/s at 5 m, since tilt pivots on what you aim at) and the lean (right-click + mouse) is as fast as your hand: tilt away fast, shoot the cut before it catches up | Done (first version; tune `BLOB_TURN` / `BLOB_MIN_ANGLE` in `game.ts`) |
| **Sentinel** | Stalk, orange core, two gimbal rings | Never moves. Its slice rotates at a fixed rate (a 4D lighthouse, `SENTINEL_SWEEP`) and it fires when the sweep passes through you. Ring angle shows the sweep phase | Done (first version) |

Rejected: humans (meh; their vertical cut is a featureless pill). Not kept for now: chain (segmented
crawler on a 4D route), kite (flat plate, invisible edge-on).

Player feedback so far: blobs that re-aligned instantly were impossible to kill ("never see its
exposed side"); self-protection is good, it just has to be beatable. Hence the finite turn rate.

## Visual rules

- **Readable three ways.** You often meet an enemy only as a tilted cut or as a halo, so silhouette,
  cut and halo should each identify the kind. Legs, rings and segments cut into recognisable dots and bars.
- **The shape shows the rule.** Barrel = aim, gimbal angle = sweep phase.
- **One orange part per creature** (`material 1` in the shader): its weapon / weak point, and what
  the player would take from a kill (see below).
- **Animation runs on game time**, so a frozen frame (time stopped) is a clear pose to read.

## What a kill gives you (ideas, not implemented)

Taking the enemy's weapon turns "clear the room" into "choose the order". Proposed 4D version:

- **Take the payload (recommended).** Start a level with one shot or none; each kill drops its orange
  part, a weapon with 4D behaviour: turret = plain rifle; sentinel lens = bullet whose slice keeps
  rotating; blob core = splits into an ana and a kata half; (chain stinger = fires straight ana/kata).
- **Bullets die with their shooter (recommended, cheap).** Killing the shooter becomes an alternative
  to dodging; kill order matters.
- Maybe: kills that change the room (blob splits at ±W), a shot budget as par for scoring.

## Implementation

- Shapes: `creature3D` in `sdf.ts` (CPU) and its GLSL copy in `shader.ts`; keep them in sync.
  Constants (`STRIDER`, `BLOB`, `SENTINEL`, `CREATURE`) live in `sdf.ts` and are injected.
- An enemy's frame: `normal` (its hyperplane), `fwd` (facing inside it, kept orthogonal by `orthoFwd`),
  side = normal × fwd in XZW. Local coordinates are (side, up, forward).
- Per enemy in the `Scene` UBO: `uEnemyPos`, `uEnemyNormal`, `uEnemyState` (flash, scale, sees you,
  kind), `uEnemyFwd` (xzw facing, y animation phase).
- The shader skips enemies whose bounding ball (`CREATURE[kind].bound`) is farther than the nearest
  terrain (`mapEnemies(p, dmax, …)`), and each primary / shadow ray only considers enemies whose ball it
  passes near (`enemyMask`); `calcNormal` and the strider's leg loop start at `ZERO` so the
  compiler doesn't inline/unroll the creature code several times.
- Hits: `creatureSDF` (exact shape). Player bullets remember their shooter's slice normal (blob rule).
- Cost: on NVIDIA at 1080p the frame went from ~12.7 to ~19–21 ms at spawn, measured while another
  session was also using the GPU, so not reliable; the user reports it plays fine. Per-ray culling (Dec 2026) brought "6 enemies close" at scale 1 from 25.4 to 15.8 ms.
