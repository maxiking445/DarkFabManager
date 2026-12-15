#!/bin/sh
set -eu
test "$(id -u)" -ne 0
unset DISPLAY WAYLAND_DISPLAY
export HOME="$DATA_DIR/home"
mkdir -p "$HOME" "$DATA_DIR/worktrees/smoke"
node --import tsx server/index.ts &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
cd "$DATA_DIR/worktrees/smoke"
curl -fsS --retry 20 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$PORT/api/health"
"$DARKFAB_BROWSER" > page.html
grep -q '<strong>DarkFab</strong>' page.html
"$DARKFAB_BROWSER" page.png
test "$(od -An -tx1 -N8 page.png | tr -d ' ')" = 89504e470d0a1a0a
wc -c page.html page.png
