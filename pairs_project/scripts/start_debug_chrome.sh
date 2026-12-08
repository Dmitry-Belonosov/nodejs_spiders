#!/usr/bin/env bash
# Launch everyday Chrome with a remote-debugging port so the spider can attach:
#   ./scripts/start_debug_chrome.sh
#   CONNECT=9222 HEADLESS=0 CHALLENGES=solve node run.js
#
# Use a separate profile so it does not fight your personal Chrome window.
set -euo pipefail
PORT="${1:-9222}"
PROFILE="${CHROME_DEBUG_PROFILE:-/tmp/chrome-debug-profile-pairs}"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$PROFILE"
echo "Chrome debug profile: $PROFILE"
echo "Attach with: CONNECT=$PORT HEADLESS=0 CHALLENGES=solve PARALLEL_SITES=4 node run.js"
# --disable-extensions: AO/CF Turnstile fails with "incompatible browser extension"
exec "$CHROME" \
  --remote-debugging-port="$PORT" \
  --user-data-dir="$PROFILE" \
  --disable-extensions \
  --no-first-run \
  --no-default-browser-check \
  --window-size=1440,1000 \
  --lang=en-GB \
  "about:blank"
