#!/usr/bin/env bash
# Usage: scripts/live_e2e.sh offline|live [--yes-spend]
#
# Full-pipeline end-to-end test (apps/orchestrator/tests/test_pipeline_e2e.py): real HTTP API, real
# ARQ worker, a muse2api gateway, real FFmpeg, ffprobe verification of every media file.
#   offline  in-process fake gateway serving a real ffmpeg-made MP4 (free, same as CI job arq-e2e).
#   live     a REAL muse2api gateway generates a REAL, PAID ~4 s video (4-10+ minutes, one account).
#
# live reads MUSE2API_LIVE_URL and MUSE2API_LIVE_KEY from the environment only. The key is never an
# argument, is never echoed and never appears on a command line (ps). Spending needs --yes-spend or
# MUSE2API_LIVE_CONFIRM_SPEND=1. Optional: MUSE2API_LIVE_VIDEO_MODEL (default muse-video),
# MUSE2API_LIVE_TIMEOUT seconds (default 1500), LIVE_E2E_REPORT_DIR.
#
# A throwaway redis:7-alpine container on a random free port is started and always removed; the
# Redis on 127.0.0.1:6379 (your dev stack) is never used because the suite flushes its database.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORCH="$ROOT/apps/orchestrator"

usage() {
  echo "Usage: scripts/live_e2e.sh offline|live [--yes-spend]" >&2
  echo "  live needs MUSE2API_LIVE_URL and MUSE2API_LIVE_KEY in the environment (never as arguments)." >&2
}
die() { echo "live_e2e: $1" >&2; exit "${2:-1}"; }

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

# --- mode specific checks ------------------------------------------------------------------
if [ "$mode" = "live" ]; then
  missing=""
  [ -n "${MUSE2API_LIVE_URL:-}" ] || missing="$missing MUSE2API_LIVE_URL"
  [ -n "${MUSE2API_LIVE_KEY:-}" ] || missing="$missing MUSE2API_LIVE_KEY"
  [ -z "$missing" ] || die "live mode requires these environment variables:$missing (nothing was started, nothing was spent)"
  if [ "$yes_spend" = "1" ]; then export MUSE2API_LIVE_CONFIRM_SPEND=1; fi
  [ "${MUSE2API_LIVE_CONFIRM_SPEND:-}" = "1" ] \
    || die "live mode creates ONE PAID video (~4 s, about 4-10+ minutes on one real muse.ai account). Re-run with --yes-spend or MUSE2API_LIVE_CONFIRM_SPEND=1 to confirm; refusing to spend."
  case "$MUSE2API_LIVE_URL" in
    http://*|https://*) ;;
    *) die "MUSE2API_LIVE_URL must start with http:// or https://" ;;
  esac
  case "$MUSE2API_LIVE_URL" in
    *@*|*\?*|*\#*) die "MUSE2API_LIVE_URL must not contain credentials, a query string or a fragment" ;;
  esac
  live_base="${MUSE2API_LIVE_URL%/}"
  echo "WARNING: live mode will generate one real, paid video through ${live_base%%[?#]*}."
  echo "         Expect roughly 4-10+ minutes (timeout ${MUSE2API_LIVE_TIMEOUT:-1500}s) on one real account."
  echo "         Start the gateway with the browser driver and MUSE2API_VIDEO_TIMEOUT=1200 (ops/MUSE2API_LIVE_CHECK.md)."
  # /readyz needs no key. Refuse if the gateway is unreachable, not ready, or has no usable account.
  ready_body="$(mktemp "${TMPDIR:-/tmp}/live_e2e_readyz.XXXXXX")"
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

# --- throwaway Redis -----------------------------------------------------------------------
suffix="$("$PYTHON" -c "import secrets; print(secrets.token_hex(4))")"
container="muse-live-e2e-redis-$suffix"
started=0
cleanup() {
  if [ "$started" = "1" ]; then
    docker rm -f "$container" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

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
export TEST_REDIS_URL="redis://127.0.0.1:${port}/0"
echo "throwaway Redis: ${container} on 127.0.0.1:${port} (removed on exit)"

# --- run -----------------------------------------------------------------------------------
if [ -z "${LIVE_E2E_REPORT_DIR:-}" ]; then
  LIVE_E2E_REPORT_DIR="$ORCH/.live-e2e-reports/$(date -u +%Y%m%dT%H%M%SZ)-$mode"
fi
export LIVE_E2E_REPORT_DIR
export PIPELINE_E2E_MODE="$mode"
export REQUIRE_FFMPEG=1 REQUIRE_ARQ_E2E=1
k_args=()
if [ "$mode" = "live" ]; then k_args=(-k full_pipeline); fi

echo "==> full-pipeline E2E (${mode})"
rc=0
( cd "$ORCH" && PYTHONPATH="$ROOT/apps/media-engine${PYTHONPATH:+:$PYTHONPATH}" \
    "$PYTHON" -m pytest -q -s -rs --tb=short -p no:cacheprovider tests/test_pipeline_e2e.py ${k_args[@]+"${k_args[@]}"} ) || rc=$?

if [ -f "$LIVE_E2E_REPORT_DIR/report.md" ]; then
  echo "report: $LIVE_E2E_REPORT_DIR/report.md (and report.json)"
else
  echo "report: not written (the run stopped before the pipeline test)." >&2
fi
[ "$rc" -eq 0 ] && echo "OK: full-pipeline E2E (${mode}) passed" || echo "FAIL: full-pipeline E2E (${mode}) exited with ${rc}" >&2
exit "$rc"
