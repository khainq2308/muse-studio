"""Real stack for the browser (Playwright) end-to-end test: ``python -m tests.ui_stack``.

Starts, on one throwaway SQLite and one real Redis (``TEST_REDIS_URL``, an EMPTY database that is
flushed on exit; scripts/ui_e2e_real.sh starts a throwaway container):

* the real API (uvicorn) and the real ARQ worker as two processes (``tests/arq_harness.run_stack``),
* ``offline``: the in-process ``FakeVideoGateway`` serving a REAL ffmpeg-made MP4 (free),
* ``live``: NO gateway object. The gateway URL comes from ``MUSE2API_LIVE_URL``; the key is read by
  the Playwright process from ``MUSE2API_LIVE_KEY`` and never touches this module, the handoff
  file, argv or logs (``run_stack`` also strips it from the API/worker environment).

It writes a JSON handoff file (``--handoff`` or ``UI_STACK_HANDOFF``) with NON-secret values only
and then blocks until SIGTERM/SIGINT (or, with ``--exit-on-stdin-eof``, until stdin closes). The
admin token is generated for this throwaway stack. In ``offline`` the handoff also carries the key
of the throwaway fake gateway (it protects nothing); in ``live`` there is no key anywhere in it.

A tiny loopback "control" server exposes read-only facts the browser test cannot see otherwise:
what the fake gateway received (paths and counts only), the request lines the API logged
(method, path, status; no query strings, no bodies) and the recorded asset rows (read-only SQLite:
id, type, mime, size, sha256, relative path). It is the cross-check that the browser's
traffic really reached the real API.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import sqlite3
import sys
import tempfile
import threading
import uuid
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from tests.arq_harness import Stack, run_stack, tail
from tests.pipeline_e2e_support import (
    MODE_LIVE,
    MODE_OFFLINE,
    ConfigError,
    FakeVideoGateway,
    build_test_video,
    redact,
    tool_available,
)

PIPELINE_ENV = {
    # Same payload settings as the evidence run and tests/test_pipeline_e2e.py.
    "MUSE2API_VIDEO_PAYLOAD_PROFILE": "www222fff",
    "MUSE2API_VIDEO_SIZE": "16:9",
}
PROXY_ENV_KEYS = frozenset(
    {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"}
)
_REQUEST_LINE = re.compile(r"request method=(?P<method>[A-Z]+) path=(?P<path>\S+) status=(?P<status>\d{3})")


def validate_live_url(raw: str) -> str:
    """The same rules as ``resolve_config``: absolute http(s), no credentials/query/fragment."""
    parts = urlsplit(raw)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ConfigError("MUSE2API_LIVE_URL must be an absolute http(s) URL such as http://127.0.0.1:18610.")
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        raise ConfigError("MUSE2API_LIVE_URL must not contain credentials, a query string or a fragment.")
    try:
        parts.port  # noqa: B018 - raises ValueError for an invalid port
    except ValueError as exc:
        raise ConfigError("MUSE2API_LIVE_URL has an invalid port.") from exc
    return raw.rstrip("/")


def api_request_lines(api_log: Path) -> list[dict[str, Any]]:
    """Request lines the API logged: ``method``, ``path``, ``status`` only."""
    try:
        text = api_log.read_text(errors="replace")
    except OSError:
        return []
    return [
        {"method": m["method"], "path": m["path"], "status": int(m["status"])}
        for m in (_REQUEST_LINE.search(line) for line in text.splitlines())
        if m
    ]


def asset_rows(db_path: Path | None, project_id: str) -> list[dict[str, Any]]:
    """Recorded asset rows (read-only SQLite): the public API does not expose sha256/size."""
    if db_path is None:
        return []
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, asset_type, mime_type, size_bytes, sha256, storage_rel_path "
            "FROM assets WHERE project_id = ?",
            (project_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def gateway_facts(gateway: FakeVideoGateway | None) -> dict[str, Any]:
    if gateway is None:
        return {"available": False}
    with gateway.lock:
        return {
            "available": True,
            "video_posts": len(gateway.video_posts),
            "paths_seen": list(gateway.paths_seen),
            "unauthorized_requests": gateway.unauthorized_requests,
        }


class ControlServer:
    """Loopback JSON server: ``/gateway``, ``/api-requests``, ``/assets?project_id=`` (read-only, no secrets)."""

    def __init__(self, stack: Stack, gateway: FakeVideoGateway | None) -> None:
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                parts = urlsplit(self.path)
                path = parts.path
                if path == "/gateway":
                    payload: Any = gateway_facts(owner.gateway)
                elif path == "/api-requests":
                    payload = {"requests": api_request_lines(owner.stack.api_log)}
                elif path == "/assets":
                    project_id = (parse_qs(parts.query).get("project_id") or [""])[0]
                    payload = {"assets": asset_rows(owner.stack.db_path, project_id)}
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                body = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.stack = stack
        self.gateway = gateway
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"

    def start(self) -> None:
        threading.Thread(target=self._server.serve_forever, name="ui-stack-control", daemon=True).start()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()


def save_logs(stack: Stack, directory: Path, *secrets: str) -> None:
    """Keep the (redacted) tail of the process logs next to the report; the workdir is removed."""
    directory.mkdir(parents=True, exist_ok=True)
    for name, log in (("api.log", stack.api_log), ("worker.log", stack.worker_log)):
        text = redact(tail(log, 400), *secrets)
        (directory / name).write_text(text + "\n", encoding="utf-8")


def write_handoff(path: Path, document: dict[str, Any]) -> None:
    """Atomic write so the reader never sees a half-written file."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Start the real stack for the browser E2E test.")
    parser.add_argument("--mode", choices=(MODE_OFFLINE, MODE_LIVE), default=os.environ.get("UI_E2E_MODE", MODE_OFFLINE))
    parser.add_argument("--handoff", default=os.environ.get("UI_STACK_HANDOFF", ""))
    parser.add_argument("--exit-on-stdin-eof", action="store_true")
    parser.add_argument(
        "--logs-dir",
        default=os.environ.get("UI_STACK_LOGS_DIR", ""),
        help="copy the redacted tail of the API and worker logs here on shutdown (they are deleted otherwise)",
    )
    args = parser.parse_args(argv)
    if not args.handoff:
        print("ui_stack: --handoff (or UI_STACK_HANDOFF) is required.", file=sys.stderr)
        return 2
    handoff = Path(args.handoff).resolve()
    redis_url = os.environ.get("TEST_REDIS_URL", "").strip()
    if not redis_url.startswith("redis://"):
        print("ui_stack: TEST_REDIS_URL (a throwaway redis:// database) is required.", file=sys.stderr)
        return 2
    if not tool_available():
        print("ui_stack: ffmpeg/ffprobe are required.", file=sys.stderr)
        return 2

    live = args.mode == MODE_LIVE
    live_url = ""
    if live:
        try:
            live_url = validate_live_url((os.environ.get("MUSE2API_LIVE_URL") or "").strip())
        except ConfigError as exc:
            print(f"ui_stack: {exc}", file=sys.stderr)
            return 2

    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    if args.exit_on_stdin_eof:
        def watch_stdin() -> None:
            sys.stdin.read()
            stop.set()

        threading.Thread(target=watch_stdin, name="stdin-eof", daemon=True).start()

    admin_token = "ui-e2e-admin-" + uuid.uuid4().hex
    gateway: FakeVideoGateway | None = None
    gateway_key = ""
    scratch = tempfile.TemporaryDirectory(prefix="muse_ui_stack_")
    try:
        if not live:
            gateway_key = "sk-offline-gateway-" + uuid.uuid4().hex[:16]
            media = build_test_video(Path(scratch.name) / "source.mp4")
            # A few "processing" polls keep the generation visibly in flight, so the browser test
            # can observe the UI turning a running task into a take without a reload.
            polls = int(os.environ.get("UI_STACK_FAKE_PROCESSING_POLLS", "2"))
            gateway = FakeVideoGateway(key=gateway_key, media=media, processing_polls=polls)
            gateway.start()
        with run_stack(
            redis_url,
            gateway=gateway,
            admin_token=admin_token,
            extra_env=PIPELINE_ENV,
            workdir_prefix="muse_ui_e2e_",
            keep_env_keys=PROXY_ENV_KEYS if live else frozenset(),
        ) as stack:
            control = ControlServer(stack, gateway)
            control.start()
            try:
                document: dict[str, Any] = {
                    "mode": args.mode,
                    "api_url": stack.api_url,
                    "admin_token": admin_token,
                    "gateway_url": live_url if live else (gateway.base_url if gateway else ""),
                    "control_url": control.url,
                    "media_root": str(stack.media_root),
                    "db_path": str(stack.db_path),
                }
                if not live:
                    document["gateway_key"] = gateway_key  # throwaway fake gateway only
                write_handoff(handoff, document)
                print(f"ui_stack: ready ({args.mode}); api={stack.api_url} handoff={handoff}", flush=True)
                stop.wait()
            finally:
                control.stop()
                try:
                    handoff.unlink()
                except OSError:
                    pass
                if args.logs_dir:
                    save_logs(stack, Path(args.logs_dir), admin_token, gateway_key)
        print("ui_stack: stopped", flush=True)
        return 0
    finally:
        if gateway is not None:
            gateway.stop()
        scratch.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
