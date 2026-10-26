"""Unit tests for the pure helpers of ``tests/ui_stack.py`` (no Redis, no processes, no network)."""
from __future__ import annotations

import json
import sqlite3
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from tests.pipeline_e2e_support import ConfigError, FakeVideoGateway
from tests.ui_stack import (
    ControlServer,
    api_request_lines,
    asset_rows,
    gateway_facts,
    validate_live_url,
    write_handoff,
)


@pytest.mark.parametrize(
    "raw",
    [
        "ftp://gateway.example",
        "not-a-url",
        "http://user:pass@gateway.example",
        "http://gateway.example?key=abc",
        "http://gateway.example#frag",
        "http://gateway.example:99999",
    ],
)
def test_validate_live_url_refuses_unsafe_values(raw: str) -> None:
    with pytest.raises(ConfigError):
        validate_live_url(raw)


def test_validate_live_url_accepts_and_normalizes() -> None:
    assert validate_live_url("http://127.0.0.1:18610/") == "http://127.0.0.1:18610"
    assert validate_live_url("https://gateway.example") == "https://gateway.example"


def test_api_request_lines_keeps_only_method_path_status(tmp_path: Path) -> None:
    log = tmp_path / "api.log"
    log.write_text(
        "INFO request method=GET path=/api/v1/projects status=200 duration_ms=1.0\n"
        "something unrelated Authorization: Bearer sk-secret-value\n"
        "INFO request method=POST path=/api/v1/queue/tasks status=201 duration_ms=5.2\n",
        encoding="utf-8",
    )
    assert api_request_lines(log) == [
        {"method": "GET", "path": "/api/v1/projects", "status": 200},
        {"method": "POST", "path": "/api/v1/queue/tasks", "status": 201},
    ]
    assert api_request_lines(tmp_path / "missing.log") == []


def test_asset_rows_reads_the_database_read_only(tmp_path: Path) -> None:
    db = tmp_path / "e2e.db"
    with sqlite3.connect(db) as conn:
        conn.execute(
            "CREATE TABLE assets (id TEXT, project_id TEXT, asset_type TEXT, mime_type TEXT, "
            "size_bytes INTEGER, sha256 TEXT, storage_rel_path TEXT)"
        )
        conn.execute("INSERT INTO assets VALUES ('a1', 'p1', 'video', 'video/mp4', 10, 'ab', 'p1/a1.mp4')")
        conn.execute("INSERT INTO assets VALUES ('a2', 'p2', 'video', 'video/mp4', 11, 'cd', 'p2/a2.mp4')")
    assert asset_rows(db, "p1") == [
        {
            "id": "a1", "asset_type": "video", "mime_type": "video/mp4",
            "size_bytes": 10, "sha256": "ab", "storage_rel_path": "p1/a1.mp4",
        }
    ]
    assert asset_rows(None, "p1") == []


def test_gateway_facts_without_and_with_a_fake_gateway() -> None:
    assert gateway_facts(None) == {"available": False}
    gateway = FakeVideoGateway(key="sk-test-key-1234", media=b"x")
    gateway.paths_seen.append("POST /v1/videos")
    gateway.video_posts.append({"idempotency_key": "k", "body": {}, "task_id": "t"})
    assert gateway_facts(gateway) == {
        "available": True,
        "video_posts": 1,
        "paths_seen": ["POST /v1/videos"],
        "unauthorized_requests": 0,
    }


def test_write_handoff_is_atomic_and_contains_no_temp_file(tmp_path: Path) -> None:
    target = tmp_path / "handoff.json"
    write_handoff(target, {"mode": "offline", "api_url": "http://127.0.0.1:1"})
    assert json.loads(target.read_text()) == {"api_url": "http://127.0.0.1:1", "mode": "offline"}
    assert [path.name for path in tmp_path.iterdir()] == ["handoff.json"]


def test_control_server_serves_read_only_json(tmp_path: Path) -> None:
    class FakeStack:
        api_log = tmp_path / "api.log"
        db_path = None

    FakeStack.api_log.write_text("INFO request method=GET path=/healthz status=200 duration_ms=1\n")
    server = ControlServer(FakeStack(), None)  # type: ignore[arg-type]
    server.start()
    try:
        def fetch(path: str) -> dict:
            with urllib.request.urlopen(server.url + path, timeout=5) as response:  # noqa: S310 - loopback
                return json.loads(response.read())

        assert fetch("/gateway") == {"available": False}
        assert fetch("/api-requests") == {"requests": [{"method": "GET", "path": "/healthz", "status": 200}]}
        assert fetch("/assets?project_id=p1") == {"assets": []}
        with pytest.raises(urllib.error.HTTPError) as unknown:
            fetch("/nope")
        assert unknown.value.code == 404
    finally:
        server.stop()
