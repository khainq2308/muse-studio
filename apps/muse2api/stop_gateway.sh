#!/usr/bin/env bash
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if [ -f data/gateway.pid ]; then
  PID=$(cat data/gateway.pid)
  if kill -0 "$PID" 2>/dev/null; then
    echo "Stopping muse2api gateway (PID $PID)..."
    kill "$PID" 2>/dev/null || true
    # Let it shut down cleanly: its shutdown also closes the Chromium it started.
    for _ in $(seq 1 15); do
      kill -0 "$PID" 2>/dev/null || break
      sleep 1
    done
  fi
  rm -f data/gateway.pid
fi

# Ensure port 18610 and any orphan gateway processes are cleared
pkill -9 -f "python -m muse2api" 2>/dev/null || true
lsof -ti :18610 | xargs kill -9 2>/dev/null || true

# A Chromium left behind by a killed gateway keeps the CDP port and grows for hours (2026-12-18:
# one survived four hours of restarts and starved the machine). Stop only the one that uses this
# gateway's profile.
PROFILE="$DIR/data/browser-profile"
CHROME_PIDS=$(pgrep -f -- "--user-data-dir=$PROFILE" 2>/dev/null | tr '\n' ' ')
if [ -n "$CHROME_PIDS" ]; then
  # shellcheck disable=SC2086
  kill $CHROME_PIDS 2>/dev/null || true
  sleep 3
  # shellcheck disable=SC2086
  kill -9 $CHROME_PIDS 2>/dev/null || true
fi
echo "Gateway stopped."
