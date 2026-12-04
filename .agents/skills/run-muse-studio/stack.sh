#!/usr/bin/env bash
# Throwaway local MuseStudio stack for driving the UI in a real browser:
#   orchestrator (current code) on :8010 against a COPY of apps/orchestrator/musestudio_dev.db,
#   Vite dev server on :5174 proxying /api to it, and a temporary Redis container on :6380.
# No ARQ worker is started, so queued jobs never reach a provider: nothing is generated or spent.
# Usage: stack.sh start | stop | restart | status
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TMP_BASE="${TMPDIR:-/tmp}"
RUN_DIR="${MUSE_RUN_DIR:-${TMP_BASE%/}/muse-studio-run}"
API_PORT="${MUSE_API_PORT:-8010}"
WEB_PORT="${MUSE_WEB_PORT:-5174}"
REDIS_PORT="${MUSE_REDIS_PORT:-6380}"
REDIS_NAME="muse-run-redis"
ORCH="$ROOT/apps/orchestrator"
WEB="$ROOT/apps/studio-web"
DB_COPY="$RUN_DIR/dev_copy.db"

listening_pid() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true; }

wait_http() { # url, seconds
  local url="$1" deadline=$((SECONDS + $2))
  until curl -sf -m 2 "$url" >/dev/null 2>&1; do
    if [ "$SECONDS" -ge "$deadline" ]; then return 1; fi
    sleep 0.5
  done
}

start() {
  mkdir -p "$RUN_DIR"
  for port in "$API_PORT" "$WEB_PORT"; do
    if [ -n "$(listening_pid "$port")" ]; then
      echo "port $port is already in use (run: stack.sh stop, or set MUSE_API_PORT/MUSE_WEB_PORT)" >&2
      exit 1
    fi
  done

  # A fresh copy every start, so nothing the UI does can touch the real dev DB.
  if [ "${MUSE_KEEP_DB:-0}" != "1" ] || [ ! -f "$DB_COPY" ]; then
    if [ -f "$ORCH/musestudio_dev.db" ]; then
      cp "$ORCH/musestudio_dev.db" "$DB_COPY"
    else
      rm -f "$DB_COPY"
      echo "no apps/orchestrator/musestudio_dev.db: starting from an empty database"
    fi
  fi
  (cd "$ORCH" && DATABASE_URL="sqlite+aiosqlite:///$DB_COPY" .venv/bin/alembic upgrade head >"$RUN_DIR/alembic.log" 2>&1) || {
    echo "alembic upgrade failed; see $RUN_DIR/alembic.log" >&2
    exit 1
  }

  # The orchestrator refuses to start without Redis (it retries 5 times, then exits with code 3).
  if ! docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME"; then
    docker run -d --rm --name "$REDIS_NAME" -p "127.0.0.1:$REDIS_PORT:6379" redis:7-alpine >/dev/null
  fi

  # Redirect the whole subshell, not just the command: the backgrounded subshell would otherwise
  # keep this script's stdout open and `stack.sh start | tail` would never return.
  (cd "$ORCH" && ENVIRONMENT=development \
    REDIS_URL="redis://127.0.0.1:$REDIS_PORT/0" \
    DATABASE_URL="sqlite+aiosqlite:///$DB_COPY" \
    MEDIA_ROOT="$ORCH/storage/media" \
    exec nohup .venv/bin/python -m uvicorn muse_orchestrator.main:app --host 127.0.0.1 --port "$API_PORT" &) \
    >"$RUN_DIR/orchestrator.log" 2>&1 </dev/null
  (cd "$WEB" && ORCHESTRATOR_PROXY_TARGET="http://127.0.0.1:$API_PORT" \
    exec nohup npx vite --port "$WEB_PORT" --strictPort &) >"$RUN_DIR/vite.log" 2>&1 </dev/null

  if ! wait_http "http://127.0.0.1:$API_PORT/healthz" 60; then
    echo "orchestrator did not come up; tail of $RUN_DIR/orchestrator.log:" >&2
    tail -20 "$RUN_DIR/orchestrator.log" >&2
    exit 1
  fi
  if ! wait_http "http://127.0.0.1:$WEB_PORT/healthz" 60; then
    echo "vite did not come up; tail of $RUN_DIR/vite.log:" >&2
    tail -20 "$RUN_DIR/vite.log" >&2
    exit 1
  fi
  echo "ready: http://127.0.0.1:$WEB_PORT  (api :$API_PORT, db copy $DB_COPY, logs $RUN_DIR)"
  curl -s -m 5 "http://127.0.0.1:$WEB_PORT/api/v1/projects?limit=50" |
    python3 -c 'import json,sys
d=json.load(sys.stdin); items=d.get("items", d) if isinstance(d, dict) else d
for p in items: print("  project", p["id"], "|", p["name"])'
}

stop() {
  for port in "$WEB_PORT" "$API_PORT"; do
    pid="$(listening_pid "$port")"
    if [ -n "$pid" ]; then
      kill $pid && echo "stopped :$port"
    fi
  done
  if docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME"; then
    docker stop "$REDIS_NAME" >/dev/null && echo "removed redis container $REDIS_NAME"
  fi
}

status() {
  for url in "http://127.0.0.1:$API_PORT/healthz" "http://127.0.0.1:$WEB_PORT/healthz"; do
    if curl -sf -m 2 "$url" >/dev/null 2>&1; then echo "up   $url"; else echo "down $url"; fi
  done
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; sleep 1; start ;;
  status) status ;;
  *) echo "usage: stack.sh start|stop|restart|status" >&2; exit 2 ;;
esac
