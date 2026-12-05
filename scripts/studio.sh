#!/usr/bin/env bash
# Run the whole studio locally, gateway included: Redis, muse2api (apps/muse2api), the orchestrator API,
# its ARQ worker and Studio Web. One command up, one command down.
#
#   bash scripts/studio.sh up        # start everything (idempotent: running parts are left alone)
#   bash scripts/studio.sh down      # stop everything this script started
#   bash scripts/studio.sh status    # what is running, and the health of each part
#   bash scripts/studio.sh logs [gateway|api|worker|web]
#
# Settings: apps/orchestrator/.env and apps/muse2api/.env are read by the apps themselves; this script
# only sets REDIS_URL (to the Redis it starts) and ports. Overrides: STUDIO_API_PORT (8008),
# STUDIO_WEB_PORT (5173), STUDIO_REDIS_PORT (6381), MUSE2API_PORT (18610), STUDIO_RUN_DIR.
# The gateway keeps its accounts, cookies and browser profile in apps/muse2api/data (git-ignored).
# Starting the stack does not generate anything: generation only runs when you ask for it in the studio.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORCH="$ROOT/apps/orchestrator"
GATEWAY="$ROOT/apps/muse2api"
WEB="$ROOT/apps/studio-web"
RUN_DIR="${STUDIO_RUN_DIR:-${TMPDIR:-/tmp}/muse-studio-dev}"
API_PORT="${STUDIO_API_PORT:-8008}"
WEB_PORT="${STUDIO_WEB_PORT:-5173}"
REDIS_PORT="${STUDIO_REDIS_PORT:-6381}"
GATEWAY_PORT="${MUSE2API_PORT:-18610}"
REDIS_NAME="muse-studio-redis"
export REDIS_URL="redis://127.0.0.1:$REDIS_PORT/0"
mkdir -p "$RUN_DIR"

pid_alive() { [[ -f "$RUN_DIR/$1.pid" ]] && kill -0 "$(cat "$RUN_DIR/$1.pid")" 2>/dev/null; }

# start <name> <dir> <command...>: run in the background from <dir>, log and pid in RUN_DIR.
start() {
  local name="$1" dir="$2"
  shift 2
  if pid_alive "$name"; then
    echo "  $name already running (pid $(cat "$RUN_DIR/$name.pid"))"
    return
  fi
  (cd "$dir" && exec nohup "$@" >"$RUN_DIR/$name.log" 2>&1 </dev/null) &
  echo $! >"$RUN_DIR/$name.pid"
  echo "  $name started (pid $!, log $RUN_DIR/$name.log)"
}

wait_http() {  # wait_http <name> <url> <seconds>
  local deadline=$((SECONDS + $3))
  until curl -fsS -m 2 "$2" >/dev/null 2>&1; do
    if ((SECONDS >= deadline)); then
      echo "  $1 did not answer $2 within $3s; see $RUN_DIR/$1.log" >&2
      return 1
    fi
    sleep 1
  done
  echo "  $1 ready: $2"
}

need() {
  [[ -x "$1" ]] && return
  echo "missing $1 - $2" >&2
  exit 1
}

up() {
  need "$ORCH/.venv/bin/python" "run: cd apps/orchestrator && uv sync --locked --extra dev"
  need "$GATEWAY/.venv/bin/python" "run: cd apps/muse2api && python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'"
  [[ -d "$WEB/node_modules" ]] || { echo "missing apps/studio-web/node_modules - run: cd apps/studio-web && npm ci" >&2; exit 1; }
  if [[ ! -f "$GATEWAY/.env" ]]; then
    echo "  note: apps/muse2api/.env not found; the gateway starts with its defaults (mock driver)."
    echo "        Copy apps/muse2api/.env.example to apps/muse2api/.env and set MUSE2API_DRIVER=browser for real accounts."
  fi

  echo "redis"
  if docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME"; then
    echo "  redis already running ($REDIS_NAME on $REDIS_PORT)"
  else
    docker run -d --rm --name "$REDIS_NAME" -p "127.0.0.1:$REDIS_PORT:6379" redis:7-alpine >/dev/null
    echo "  redis started ($REDIS_NAME on $REDIS_PORT)"
  fi

  echo "gateway (muse2api)"
  MUSE2API_PORT="$GATEWAY_PORT" start gateway "$GATEWAY" .venv/bin/python -m muse2api
  wait_http gateway "http://127.0.0.1:$GATEWAY_PORT/readyz" 60

  echo "orchestrator"
  (cd "$ORCH" && .venv/bin/alembic upgrade head >"$RUN_DIR/alembic.log" 2>&1) || {
    echo "  alembic upgrade failed; see $RUN_DIR/alembic.log" >&2
    exit 1
  }
  start api "$ORCH" .venv/bin/python -m uvicorn muse_orchestrator.main:app --host 127.0.0.1 --port "$API_PORT"
  wait_http api "http://127.0.0.1:$API_PORT/readyz" 60
  start worker "$ORCH" .venv/bin/arq muse_orchestrator.workers.queue_worker.WorkerSettings

  echo "studio web"
  ORCHESTRATOR_PROXY_TARGET="http://127.0.0.1:$API_PORT" \
    start web "$WEB" npx vite --host 127.0.0.1 --port "$WEB_PORT" --strictPort
  wait_http web "http://127.0.0.1:$WEB_PORT/" 60
  echo
  echo "Studio:    http://127.0.0.1:$WEB_PORT"
  echo "API:       http://127.0.0.1:$API_PORT  (docs /docs)"
  echo "Gateway:   http://127.0.0.1:$GATEWAY_PORT/dashboard"
}

down() {
  for name in web worker api gateway; do
    if pid_alive "$name"; then
      kill "$(cat "$RUN_DIR/$name.pid")" 2>/dev/null || true
      echo "stopped $name"
    fi
    rm -f "$RUN_DIR/$name.pid"
  done
  if docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME"; then
    docker stop "$REDIS_NAME" >/dev/null && echo "stopped redis"
  fi
}

status() {
  for name in gateway api worker web; do
    if pid_alive "$name"; then echo "$name: running (pid $(cat "$RUN_DIR/$name.pid"))"; else echo "$name: stopped"; fi
  done
  docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME" && echo "redis: running" || echo "redis: stopped"
  curl -fsS -m 2 "http://127.0.0.1:$GATEWAY_PORT/readyz" >/dev/null 2>&1 && echo "gateway health: ok" || echo "gateway health: down"
  curl -fsS -m 2 "http://127.0.0.1:$API_PORT/readyz" >/dev/null 2>&1 && echo "api health: ok" || echo "api health: down"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) status ;;
  logs) tail -n 80 -f "$RUN_DIR/${2:-api}.log" ;;
  *)
    sed -n '2,15p' "$0"
    exit 2
    ;;
esac
