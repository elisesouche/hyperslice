#!/usr/bin/env bash
# Remote control for playing the game from a shell (made for Claude Code / agents).
# A headless Firefox runs tools/harness/remote.html (the real game + renderer, driven by
# commands); tools/play/server.mjs relays commands to it. Each command prints the HUD as text
# and saves a screenshot (path printed; also <out>/latest.png). Game time only advances inside
# `step`, so thinking between commands is free. See docs/testing.md.
#
#   tools/play.sh start                 start harness server (if needed), relay and headless Firefox
#   tools/play.sh stop
#   tools/play.sh look                  screenshot + HUD, no time passes
#   tools/play.sh step [k=v …]          play for a while:
#       hold=forward,left,…  actions held: forward back left right kata ana tiltUp tiltDown
#       secs=0.5             duration in real seconds at 60 fps (default: one frame)
#       turn=30 pitch=-5     mouse turn in degrees (right / up), spread over the step
#       aim=X,Y              turn so screenshot pixel X,Y lands on the crosshair (first frame)
#       shoot=1              fire on the first frame (after aim/turn)
#       noshot=1             skip the screenshot
#   tools/play.sh reset [seed=N]        restart the level (enemy randomness is seeded)
#   tools/play.sh size w=960 h=540      screenshot / render size
#   tools/play.sh debug                 true positions of everything (cheating; for diagnosis)
#   tools/play.sh ui [on=1|on=0]        toggle the debug overlay (HUD, compass) in screenshots; off by
#                                       default like the game (U in game). The text reply is always printed.
#
# Env: PLAY_DIR (screenshots + logs, default /tmp/hyperslice-play), NVIDIA=1 (render on the dGPU),
#      HARNESS_PORT (default 5199) / RELAY_PORT (default 5198) to run a second instance side by side
#      (set them, and PLAY_DIR, for every command of that instance).
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=${PLAY_DIR:-/tmp/hyperslice-play}
HPORT=${HARNESS_PORT:-5199}
RPORT=${RELAY_PORT:-5198}
RELAY=http://127.0.0.1:$RPORT
mkdir -p "$DIR"

up() { curl -s -o /dev/null --max-time 2 "$1"; }

start() {
  if ! up http://localhost:$HPORT/; then
    nohup nix-shell --run "npx vite tools/harness --port $HPORT --strictPort" >"$DIR/harness.log" 2>&1 &
    echo $! >"$DIR/harness.pid"
  fi
  if ! up $RELAY/status; then
    PORT=$RPORT OUT_DIR=$DIR nohup nix-shell --run 'node tools/play/server.mjs' >"$DIR/relay.log" 2>&1 &
    echo $! >"$DIR/relay.pid"
  fi
  for _ in $(seq 60); do up http://localhost:$HPORT/ && up $RELAY/status && break; sleep 1; done
  if ! curl -s $RELAY/status | grep -q 'connected: true'; then
    profile="$DIR/profile"; rm -rf "$profile"; mkdir -p "$profile"
    echo 'user_pref("webgl.force-enabled", true);' >"$profile/user.js"
    if [[ "${NVIDIA:-0}" == 1 ]]; then
      export __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __VK_LAYER_NV_optimus=NVIDIA_only
      export __EGL_VENDOR_LIBRARY_FILENAMES=/run/opengl-driver/share/glvnd/egl_vendor.d/10_nvidia.json
    fi
    nohup firefox --headless --profile "$profile" --no-remote \
      "http://localhost:$HPORT/remote.html?relay=$RPORT" >"$DIR/firefox.log" 2>&1 &
    echo $! >"$DIR/firefox.pid"
  fi
  for _ in $(seq 60); do curl -s $RELAY/status | grep -q 'connected: true' && break; sleep 1; done
  curl -s $RELAY/status
}

stop() {
  for p in firefox relay harness; do
    [[ -f "$DIR/$p.pid" ]] && { pkill -P "$(cat "$DIR/$p.pid")" 2>/dev/null || true; kill "$(cat "$DIR/$p.pid")" 2>/dev/null || true; rm -f "$DIR/$p.pid"; }
  done
  pkill -f -- "--profile $DIR/profile" 2>/dev/null || true
  echo stopped
}

op=${1:-look}; shift || true
case $op in
  start) start ;;
  stop) stop ;;
  *)
    args=(--get --data-urlencode "op=$op")
    for kv in "$@"; do args+=(--data-urlencode "$kv"); done
    curl -s --max-time 200 "${args[@]}" $RELAY/cmd
    ;;
esac
