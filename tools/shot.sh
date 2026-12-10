#!/usr/bin/env bash
# Headless Firefox screenshot of a page (used with the test harness, see docs/testing.md).
#
#   tools/shot.sh <url> <out.png> [WIDTHxHEIGHT]
#
# Env:
#   NVIDIA=1  run Firefox on the NVIDIA GPU (PRIME render offload) — use for performance numbers
#   RFP=1     enable privacy.resistFingerprinting (reproduces the user's hardened Firefox limits;
#             note it scrambles canvas read-backs, so images come out as noise — only logs are useful)
#
# Headless screenshots do NOT capture WebGL canvases directly: harness pages copy frames into
# <img>/<canvas 2d> elements. First runs sometimes exit without writing a file, so we retry.
set -euo pipefail
url=$1; out=$2; size=${3:-1300x1600}
profile=$(mktemp -d)
trap 'rm -rf "$profile"' EXIT
{
  echo 'user_pref("webgl.force-enabled", true);'
  [[ "${RFP:-0}" == 1 ]] && echo 'user_pref("privacy.resistFingerprinting", true);'
} > "$profile/user.js"
if [[ "${NVIDIA:-0}" == 1 ]]; then
  export __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __VK_LAYER_NV_optimus=NVIDIA_only
  export __EGL_VENDOR_LIBRARY_FILENAMES=/run/opengl-driver/share/glvnd/egl_vendor.d/10_nvidia.json
fi
rm -f "$out"
for attempt in 1 2 3; do
  timeout 280 firefox --headless --profile "$profile" --no-remote \
    --window-size="${size/x/,}" --screenshot "$out" "$url" >/dev/null 2>&1 || true
  [[ -f "$out" ]] && { echo "$out"; exit 0; }
  pkill -f -- "--profile $profile" || true
  sleep 2
done
echo "screenshot failed: $url" >&2
exit 1
