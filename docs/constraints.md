# Constraints (the user's machine) and why the code looks this way

## Hardened Firefox (`privacy.resistFingerprinting`)

- **WebGL limits are clamped to the spec minimums**: `MAX_FRAGMENT_UNIFORM_VECTORS = 224`. The shader
  originally used ~300 and failed to compile. That limit only covers the *default* uniform block, so the
  per-object arrays (prims, enemies, bullets) now live in a uniform buffer object, the `Scene` block. UBOs have their
  own limit (WebGL2 guarantees 16 KB = 1024 vec4 per block; headless Firefox with RFP reports 64 KB × 15 blocks).
  Both budgets are tracked in `shader.ts` (`DEFAULT_UNIFORM_VECTORS` ~19, `SCENE_BLOCK_VECTORS` ~416) and
  checked at startup with a readable error. Every int/float uniform array element costs a full vec4 slot —
  pack scalars into vec4s.
  - The UBO costs ~1–1.5% frame time on the Iris Xe compared with plain uniforms at the same caps
    (none measurable on NVIDIA); raising the caps from 22/6/24 to 48/12/32 costs another ~1.5–2%.
  - The bullet trails stay in the default block: they are bit-packed `uvec4`s, and three.js writes UBOs
    through a Float32Array.
  - A data-texture layout (no uniform limit) was tried and was ~1.8x slower on the raymarch; if the
    budget becomes too tight, consider texture data for rarely-read things only, and benchmark.
- **Key events are spoofed as US QWERTY** (code derived from the typed letter), so physical
  `KeyboardEvent.code` bindings break on AZERTY. Controls bind to letters per layout (`layout.ts`);
  AZERTY is auto-detected only when the browser reports real codes, otherwise the player presses L.
  The choice persists in localStorage (which may itself be disabled — all storage access is try/catch).
- **The GPU renderer string is generic** ("Intel(R) HD Graphics, or similar") — it says nothing about
  the actual GPU.
- **Canvas read-backs are randomized**, so screenshots of WebGL output under RFP are noise.
- **`MAX_TEXTURE_SIZE` = 2048 and `devicePixelRatio` = 2** (both spoofed). Any render target sized
  from the canvas' device resolution can exceed 2048 and come out incomplete — the screen is then
  simply black, with no error. `render.ts` clamps every target to the limit; `diag.html` checks it.

## Hybrid GPU laptop (NixOS, Wayland/niri)

Intel Iris Xe drives the display; an NVIDIA RTX 2000 Ada is available via PRIME render offload.
Firefox runs on Intel unless started with the offload env vars (see `tools/shot.sh` for the exact
set); WebGL's `powerPreference` does not switch GPUs on Linux. NVIDIA is ~4.5x faster for this
renderer. Check with `nvidia-smi` (a firefox process should be listed). The NixOS config does not set
up `nvidia-offload`; don't change system config without asking.

The game always raymarches at full resolution (no dynamic resolution; see architecture.md). Target the
NVIDIA GPU (`tools/run.sh` starts Firefox on it); on the Intel iGPU full resolution is far below 60 fps.

## Environment

- NixOS: no global `node` or `python3`. Use `nix-shell --run '…'` (Node 22 from `shell.nix`) and
  shell/perl/sed for scripting.
- Headless Firefox is available for verification (see testing.md).
