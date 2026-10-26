#!/usr/bin/env bash
# Usage: scripts/ui_e2e_real.sh offline|live [--yes-spend]
#
# Real-browser (Playwright/Chromium) end-to-end test of the product UI with NO API mocking:
#   project -> connection -> script -> shots -> generate a take -> select -> Edit -> Deliver (MP4).
# Stack under test: real API + real ARQ worker + real Redis + real FFmpeg + a muse2api gateway.
#   offline  in-process fake gateway serving a real ffmpeg-made MP4 (free; opt-in, not in CI).
#   live     a REAL muse2api gateway generates a REAL, PAID ~4 s video (4-10+ minutes, one account).
#
# live reads MUSE2API_LIVE_URL and MUSE2API_LIVE_KEY from the environment only. The key is never an
# argument, is never echoed, is not written to the handoff file, and reaches only the Playwright
# process (the stack and the web server are started without it). Spending needs --yes-spend or
# MUSE2API_LIVE_CONFIRM_SPEND=1. Optional: MUSE2API_LIVE_VIDEO_MODEL (default muse-video),
# MUSE2API_LIVE_TIMEOUT seconds (default 1500), UI_E2E_REPORT_DIR, UI_E2E_LOCALE (en|vi).
# UI_E2E_SHOT_ACTION / UI_E2E_SCENE change the shot subject and scene title (one line each).
# The default subject is cheap to repeat but the provider may replay a stored video for it;
# use a different subject to force a fresh generation (docs/evidence/muse2api/2026-10-26-ui-full-flow-live.md).
#
# A throwaway redis:7-alpine container on a random free port is started and always removed; the
# Redis on 127.0.0.1:6379 (your dev stack) is never used because the stack flushes its database.
# Reports and screenshots: apps/orchestrator/.live-e2e-reports/<UTC>-ui-<mode>/ (git-ignored).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORCH="$ROOT/apps/orchestrator"
WEB="$ROOT/apps/studio-web"

usage() {
  echo "Usage: scripts/ui_e2e_real.sh offline|live [--yes-spend]" >&2
  echo "  live needs MUSE2API_LIVE_URL and MUSE2API_LIVE_KEY in the environment (never as arguments)." >&2
}
die() { echo "ui_e2e_real: $1" >&2; exit "${2:-1}"; }

mode="${1:-}"
[ "$#" -gt 0 ] && shift
case "$mode" in
  offline|live) ;;
  -h|--help) usage; exit 0 ;;
  *) usage; exit 2 ;;
esac
yes_spend=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes-spend) yes_spend=1 ;;
    # Never echo an unknown argument: it could be a pasted secret.
    *) usage; die "unexpected argument (credentials are only read from the environment)" 2 ;;
  esac
  shift
done

# --- mode specific checks (before anything is started) ---------------------------------------
if [ "$mode" = "live" ]; then
  missing=""
  [ -n "${MUSE2API_LIVE_URL:-}" ] || missing="$missing MUSE2API_LIVE_URL"
  [ -n "${MUSE2API_LIVE_KEY:-}" ] || missing="$missing MUSE2API_LIVE_KEY"
  [ -z "$missing" ] || die "live mode requires these environment variables:$missing (nothing was started, nothing was spent)"
  if [ "$yes_spend" = "1" ]; then export MUSE2API_LIVE_CONFIRM_SPEND=1; fi
  [ "${MUSE2API_LIVE_CONFIRM_SPEND:-}" = "1" ] \
    || die "live mode creates ONE PAID video (~4 s, about 4-10+ minutes on one real muse.ai account) through the UI. Re-run with --yes-spend or MUSE2API_LIVE_CONFIRM_SPEND=1 to confirm; refusing to spend."
  case "$MUSE2API_LIVE_URL" in
    http://*|https://*) ;;
    *) die "MUSE2API_LIVE_URL must start with http:// or https://" ;;
  esac
  case "$MUSE2API_LIVE_URL" in
    *@*|*\?*|*\#*) die "MUSE2API_LIVE_URL must not contain credentials, a query string or a fragment" ;;
  esac
fi

# --- prerequisites -------------------------------------------------------------------------
PYTHON=""
for candidate in "$ORCH/.venv/bin/python" "$ORCH/.venv/Scripts/python.exe"; do
  if [ -x "$candidate" ]; then PYTHON="$candidate"; break; fi
done
[ -n "$PYTHON" ] || die "orchestrator virtualenv not found; run: uv sync --locked --project apps/orchestrator --extra dev"
"$PYTHON" -c "import pytest, httpx, redis" >/dev/null 2>&1 \
  || die "the orchestrator virtualenv lacks test dependencies; run: uv sync --locked --project apps/orchestrator --extra dev"
command -v ffmpeg >/dev/null 2>&1 || die "ffmpeg not found in PATH"
command -v ffprobe >/dev/null 2>&1 || die "ffprobe not found in PATH"
command -v docker >/dev/null 2>&1 || die "docker not found in PATH (needed for the throwaway Redis)"
docker info >/dev/null 2>&1 || die "the docker daemon is not reachable"
command -v node >/dev/null 2>&1 || die "node not found in PATH"
[ -x "$WEB/node_modules/.bin/playwright" ] || die "frontend dependencies missing; run: (cd apps/studio-web && npm ci && npx playwright install chromium)"

if [ "$mode" = "live" ]; then
  live_base="${MUSE2API_LIVE_URL%/}"
  echo "WARNING: live mode will generate one real, paid video through ${live_base%%[?#]*}, driven through the browser UI."
  echo "         Expect roughly 4-10+ minutes (timeout ${MUSE2API_LIVE_TIMEOUT:-1500}s) on one real account."
  echo "         Start the gateway with the browser driver and MUSE2API_VIDEO_TIMEOUT=1200 (ops/MUSE2API_LIVE_CHECK.md)."
  # /readyz needs no key. Refuse if the gateway is unreachable, not ready, or has no usable account.
  ready_body="$(mktemp "${TMPDIR:-/tmp}/ui_e2e_readyz.XXXXXX")"
  http_code="$(curl -sS --max-time 15 -o "$ready_body" -w '%{http_code}' "${live_base}/readyz" 2>/dev/null || true)"
  if [ "$http_code" != "200" ]; then
    rm -f "$ready_body"
    die "gateway /readyz did not answer 200 (HTTP ${http_code:-none}): unreachable or not ready; refusing to run"
  fi
  if ! "$PYTHON" - "$ready_body" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    sys.exit("gateway /readyz did not return JSON")
accounts = data.get("accounts") if isinstance(data, dict) else None
available = accounts.get("available") if isinstance(accounts, dict) else None
if not (isinstance(data, dict) and data.get("ready") is True):
    sys.exit("gateway reports ready != true")
if isinstance(available, bool) or not isinstance(available, int) or available < 1:
    sys.exit("gateway reports accounts.available < 1 (import a muse.ai account first)")
PY
  then
    rm -f "$ready_body"
    die "gateway /readyz check failed; refusing to run"
  fi
  rm -f "$ready_body"
  echo "gateway /readyz: ready, at least one account available."
else
  # An offline run can never spend: drop any live credentials from the environment.
  unset MUSE2API_LIVE_URL MUSE2API_LIVE_KEY MUSE2API_LIVE_CONFIRM_SPEND
fi

# --- cleanup (always) ----------------------------------------------------------------------
container=""
started=0
stack_pid=""
handoff_dir=""
cleanup() {
  if [ -n "$stack_pid" ] && kill -0 "$stack_pid" 2>/dev/null; then
    kill -TERM "$stack_pid" 2>/dev/null || true
    for _ in $(seq 1 60); do
      kill -0 "$stack_pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$stack_pid" 2>/dev/null || true
  fi
  if [ "$started" = "1" ]; then
    docker rm -f "$container" >/dev/null 2>&1 || true
  fi
  if [ -n "$handoff_dir" ]; then rm -rf "$handoff_dir"; fi
}
trap cleanup EXIT INT TERM

# --- throwaway Redis -----------------------------------------------------------------------
suffix="$("$PYTHON" -c "import secrets; print(secrets.token_hex(4))")"
container="muse-ui-e2e-redis-$suffix"
port=""
for _attempt in 1 2 3; do
  port="$("$PYTHON" -c "import socket; s = socket.socket(); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1]); s.close()")"
  [ "$port" != "6379" ] || continue
  if docker run -d --rm --name "$container" -p "127.0.0.1:${port}:6379" redis:7-alpine >/dev/null 2>&1; then
    started=1
    break
  fi
done
[ "$started" = "1" ] || die "could not start the throwaway redis:7-alpine container"
for _ in $(seq 1 30); do
  if docker exec "$container" redis-cli ping 2>/dev/null | grep -q PONG; then break; fi
  sleep 1
done
docker exec "$container" redis-cli ping 2>/dev/null | grep -q PONG || die "throwaway Redis did not become ready"
echo "throwaway Redis: ${container} on 127.0.0.1:${port} (removed on exit)"

# --- report dir, handoff, real stack -------------------------------------------------------
if [ -z "${UI_E2E_REPORT_DIR:-}" ]; then
  UI_E2E_REPORT_DIR="$ORCH/.live-e2e-reports/$(date -u +%Y%m%dT%H%M%SZ)-ui-$mode"
fi
mkdir -p "$UI_E2E_REPORT_DIR"
handoff_dir="$(mktemp -d "${TMPDIR:-/tmp}/ui_e2e_handoff.XXXXXX")"
chmod 700 "$handoff_dir"
handoff="$handoff_dir/handoff.json"

echo "==> starting the real stack (${mode})"
# The stack never receives the gateway key: it only ever reaches the Playwright process.
( cd "$ORCH" && exec env -u MUSE2API_LIVE_KEY \
    TEST_REDIS_URL="redis://127.0.0.1:${port}/0" \
    PYTHONPATH="$ROOT/apps/media-engine${PYTHONPATH:+:$PYTHONPATH}" \
    "$PYTHON" -m tests.ui_stack --mode "$mode" --handoff "$handoff" --logs-dir "$UI_E2E_REPORT_DIR/stack-logs" \
    > "$UI_E2E_REPORT_DIR/stack.log" 2>&1 ) &
stack_pid=$!
for _ in $(seq 1 180); do
  [ -s "$handoff" ] && break
  if ! kill -0 "$stack_pid" 2>/dev/null; then
    tail -n 30 "$UI_E2E_REPORT_DIR/stack.log" >&2 || true
    die "the stack exited before it was ready (log: $UI_E2E_REPORT_DIR/stack.log)"
  fi
  sleep 1
done
[ -s "$handoff" ] || die "the stack did not become ready within 180 s (log: $UI_E2E_REPORT_DIR/stack.log)"
echo "stack ready."

web_port="${UI_E2E_WEB_PORT:-$("$PYTHON" -c "import socket; s = socket.socket(); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1]); s.close()")}"

# --- run Playwright --------------------------------------------------------------------------
export UI_E2E_MODE="$mode" UI_E2E_HANDOFF="$handoff" UI_E2E_REPORT_DIR UI_E2E_WEB_PORT="$web_port"
echo "==> browser E2E (${mode}) on http://127.0.0.1:${web_port}"
rc=0
( cd "$WEB" && npx playwright test -c e2e-real/playwright.real.config.ts ) || rc=$?

if [ -f "$UI_E2E_REPORT_DIR/report.md" ]; then
  echo "report: $UI_E2E_REPORT_DIR/report.md (and report.json, screenshots/)"
else
  echo "report: not written (the run stopped before the test body)." >&2
fi
[ "$rc" -eq 0 ] && echo "OK: browser E2E (${mode}) passed" || echo "FAIL: browser E2E (${mode}) exited with ${rc}" >&2
exit "$rc"
