#!/usr/bin/env bash
# Run the dev server in the foreground and open the game in a Firefox on the NVIDIA GPU (in the background).
# Ctrl-C stops the server and closes that Firefox.
#
# Firefox uses its own profile (RUN_DIR/profile, kept between runs) so it starts a separate process on the
# NVIDIA GPU instead of opening a tab in an already-running Firefox (which would stay on the iGPU).
# Env: PORT (default 5173), RUN_DIR (Firefox profile + log; default /tmp/hyperslice-run).
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=${PORT:-5173}
DIR=${RUN_DIR:-/tmp/hyperslice-run}
URL=http://localhost:$PORT/
mkdir -p "$DIR/profile"

up() { curl -s -o /dev/null --max-time 2 "$URL"; }

if up; then
  echo "something is already serving $URL; stop it first" >&2
  exit 1
fi

# Wait for the server, then launch Firefox on the dGPU.
(
  for _ in $(seq 60); do up && break; sleep 1; done
  up || exit 0
  export __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __VK_LAYER_NV_optimus=NVIDIA_only
  export __EGL_VENDOR_LIBRARY_FILENAMES=/run/opengl-driver/share/glvnd/egl_vendor.d/10_nvidia.json
  exec firefox --profile "$DIR/profile" --no-remote "$URL" >"$DIR/firefox.log" 2>&1
) &
launcher=$!

cleanup() {
  kill "$launcher" 2>/dev/null || true
  pkill -f -- "--profile $DIR/profile" 2>/dev/null || true
}
trap cleanup EXIT

nix-shell --run "npx vite --port $PORT --strictPort"
