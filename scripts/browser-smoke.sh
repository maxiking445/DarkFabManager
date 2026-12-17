#!/bin/sh
set -eu
test "$(id -u)" -ne 0
unset DISPLAY WAYLAND_DISPLAY
export PORT="${PORT:-3000}"
root=$(pwd)
tmp=$(mktemp -d)
server=
trap 'test -z "$server" || kill "$server" 2>/dev/null || true; rm -rf "$tmp"' EXIT
health="http://127.0.0.1:$PORT/api/health"
# Never start a second manager on the data of a running one.
if ! curl -fsS -o /dev/null "$health" 2>/dev/null; then
  HOME="$tmp/home" DATA_DIR="$tmp/data" node --import tsx "$root/backend/src/index.ts" &
  server=$!
  curl -fsS -o /dev/null --retry 20 --retry-delay 1 --retry-connrefused "$health"
fi
export HOME="$tmp/home"
mkdir -p "$HOME"
cd "$tmp"
"${DARKFAB_BROWSER:-$root/scripts/darkfab-browser.mjs}" > page.html
grep -q 'DarkFab' page.html
"${DARKFAB_BROWSER:-$root/scripts/darkfab-browser.mjs}" page.png
test "$(od -An -tx1 -N8 page.png | tr -d ' ')" = 89504e470d0a1a0a
wc -c page.html page.png
