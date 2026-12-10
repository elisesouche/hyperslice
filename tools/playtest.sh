#!/usr/bin/env bash
# Run the scripted bots (tools/harness/playtest.html + bots.js) in headless Firefox and print
# their results. Needs the harness server (`npm run harness`, port 5199). For an agent playing
# by screenshots instead, see tools/play.sh.
#
#   tools/playtest.sh                        # all bots, 12 seeds each (seconds)
#   tools/playtest.sh 'bots=dodger&n=30'     # any playtest.html query string
set -euo pipefail
query=${1:-}
profile=$(mktemp -d)
log=$profile/out.log
cat > "$profile/user.js" <<'P'
user_pref("webgl.force-enabled", true);
user_pref("browser.dom.window.dump.enabled", true);
P
firefox --headless --profile "$profile" --no-remote "http://localhost:5199/playtest.html?$query" >"$log" 2>&1 &
ff=$!
trap 'kill $ff 2>/dev/null; pkill -f -- "--profile $profile" 2>/dev/null; rm -rf "$profile"' EXIT
for _ in $(seq 1800); do grep -q '^done$' "$log" 2>/dev/null && break; kill -0 $ff 2>/dev/null || break; sleep 1; done
grep -v -e '^\[GFX' -e '^\*\*\*' -e '^console' -e '^ *$' "$log" || true
