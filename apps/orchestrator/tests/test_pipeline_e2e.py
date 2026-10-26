"""Full-pipeline end-to-end: real HTTP API + real ARQ worker + muse2api gateway + real FFmpeg.

One flow, two modes selected by ``PIPELINE_E2E_MODE``:

* ``offline`` (default, free, runs in CI job ``arq-e2e``): the gateway is an in-process fake that
  speaks the muse2api VIDEO contract over real HTTP and serves a REAL MP4 made by ffmpeg.
* ``live``: a real muse2api gateway generates a real (paid) video. Requires
  ``MUSE2API_LIVE_URL``, ``MUSE2API_LIVE_KEY`` and ``MUSE2API_LIVE_CONFIRM_SPEND=1``; any missing
  piece FAILS (never skips, never spends). Spend is exactly one 4 s text-to-video shot. Run it
  with ``scripts/live_e2e.sh live --yes-spend`` (see ops/MUSE2API_LIVE_CHECK.md).

Flow: project -> real ``muse2api`` connection (+probe) -> one-shot script -> enqueue video task ->
worker dispatches/polls/downloads through the real ``Muse2ApiAdapter`` -> take + asset +
extracted first/last frames -> select take -> assemble timeline -> export MP4 with real FFmpeg ->
ffprobe of every media file. Observed from outside: the public API, the gateway request log and
read-only SQLite queries for what the API does not expose (recorded asset hashes).

Environment: ``TEST_REDIS_URL`` (empty throwaway database, flushed afterwards; see
tests/arq_harness.py), ffmpeg/ffprobe (``REQUIRE_FFMPEG=1`` fails instead of skipping),
``LIVE_E2E_REPORT_DIR`` (report location). The API/worker processes run with
``MUSE2API_VIDEO_PAYLOAD_PROFILE=www222fff`` and ``MUSE2API_VIDEO_SIZE=16:9`` like the evidence run.
"""
from __future__ import annotations

import os
import sqlite3
import time
import uuid
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.arq_harness import Stack, redis_url_or_skip, run_stack
from tests.pipeline_e2e_support import (
    PLACEHOLDER_MP4,
    REQUESTED_DURATION_SECONDS,
    ConfigError,
    FakeVideoGateway,
    PipelineConfig,
    RunReport,
    Secret,
    build_test_video,
    ffprobe_summary,
    public_readyz_fields,
    redact,
    resolve_config,
    resolve_report_dir,
    sha256_hex,
    tool_available,
    validate_png,
)

# --- activation (module level so that a refused live run is a visible failure, never a skip) ---
_config_error = ""
try:
    CONFIG: PipelineConfig = resolve_config(os.environ)
except ConfigError as exc:
    _config_error = str(exc)
if _config_error:
    pytest.fail(_config_error, pytrace=False)  # outside the except block: no chained traceback

if CONFIG.is_live and not os.environ.get("TEST_REDIS_URL", "").strip():
    pytest.fail(
        "PIPELINE_E2E_MODE=live needs TEST_REDIS_URL (a throwaway Redis); scripts/live_e2e.sh starts one.",
        pytrace=False,
    )
_REDIS_URL = redis_url_or_skip(require_env="REQUIRE_ARQ_E2E", suite="full-pipeline end-to-end")

if not tool_available():
    if CONFIG.is_live or os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("ffmpeg/ffprobe are required for the full-pipeline end-to-end test.", pytrace=False)
    pytest.skip("ffmpeg/ffprobe not installed; full-pipeline end-to-end tests skipped.", allow_module_level=True)

ADMIN_TOKEN = "pipeline-admin-token-" + uuid.uuid4().hex
OFFLINE_GATEWAY_KEY = "sk-offline-gateway-" + uuid.uuid4().hex[:16]
KNOWN_SECRETS: tuple[Secret | str | None, ...] = (
    CONFIG.live_key,
    OFFLINE_GATEWAY_KEY,
    ADMIN_TOKEN,
)

# A unique tag per run: a fixed prompt let the gateway/muse.ai serve a previously generated video
# (byte-identical files from different task ids), so a live pass would not prove fresh generation.
RUN_TAG = uuid.uuid4().hex[:6]
SCRIPT = f"""
SCENE 1: Snowy forest
SHOT 1: Fox runs
- Action: A red fox runs through fresh snow, take {RUN_TAG}
- Duration: {REQUESTED_DURATION_SECONDS}
"""
TERMINAL_FAIL_STATES = ("failed", "poll_timeout", "canceled")
PIPELINE_ENV = {
    # Same payload settings as the evidence run (docs/evidence/muse2api/2026-10-23-live-contract.md).
    "MUSE2API_VIDEO_PAYLOAD_PROFILE": "www222fff",
    "MUSE2API_VIDEO_SIZE": "16:9",
}
PROXY_ENV_KEYS = frozenset(
    {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"}
)


# ----------------------------------------------------------------------------- fixtures


@pytest.fixture(scope="module")
def video_bytes(tmp_path_factory: pytest.TempPathFactory) -> bytes:
    return build_test_video(tmp_path_factory.mktemp("pipeline_video") / "source.mp4")


@pytest.fixture(scope="module")
def stack(video_bytes: bytes) -> Iterator[Stack]:
    gateway: FakeVideoGateway | None = None
    if not CONFIG.is_live:
        gateway = FakeVideoGateway(key=OFFLINE_GATEWAY_KEY, media=video_bytes)
        gateway.start()
    try:
        with run_stack(
            _REDIS_URL,
            gateway=gateway,
            admin_token=ADMIN_TOKEN,
            extra_env=PIPELINE_ENV,
            workdir_prefix="muse_pipeline_e2e_",
            # A remote live gateway may need the operator's proxy; loopback never uses it.
            keep_env_keys=PROXY_ENV_KEYS if CONFIG.is_live else frozenset(),
        ) as built:
            yield built
    finally:
        if gateway is not None:
            gateway.stop()


def _gateway_url_and_key(stack: Stack) -> tuple[str, str]:
    if CONFIG.is_live:
        assert CONFIG.live_url and CONFIG.live_key
        return CONFIG.live_url, CONFIG.live_key.reveal()
    assert isinstance(stack.gateway, FakeVideoGateway)
    return stack.gateway.base_url, OFFLINE_GATEWAY_KEY


# ----------------------------------------------------------------------------- helpers


def _ok(response: httpx.Response, status: int, what: str) -> Any:
    assert response.status_code == status, f"{what}: HTTP {response.status_code} {response.text[:400]}"
    return response.json() if response.content else None


def _db_assets(stack: Stack, project_id: str) -> dict[str, dict[str, Any]]:
    """Recorded asset rows (read-only): the public API does not expose sha256/size of an asset."""
    assert stack.db_path is not None
    uri = f"file:{stack.db_path}?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, asset_type, mime_type, size_bytes, sha256, storage_rel_path "
            "FROM assets WHERE project_id = ?",
            (project_id,),
        ).fetchall()
    return {row["id"]: dict(row) for row in rows}


def _download(stack: Stack, asset_id: str) -> bytes:
    response = stack.api.get(f"/api/v1/assets/{asset_id}/download")
    assert response.status_code == 200, f"download {asset_id}: HTTP {response.status_code}"
    return response.content


def _cancel_quietly(stack: Stack, task_id: str) -> None:
    """Stop paying: ask the orchestrator (and through it the gateway) to cancel the task."""
    try:
        stack.api.post(f"/api/v1/queue/tasks/{task_id}/cancel", timeout=30.0)
    except httpx.HTTPError:
        pass


def _create_project_and_connection(
    stack: Stack, report: RunReport, *, base_url: str, api_key: str
) -> tuple[str, dict[str, Any]]:
    with report.stage("create_project"):
        project = _ok(
            stack.api.post("/api/v1/projects", json={"name": f"pipeline-e2e-{uuid.uuid4().hex[:6]}"}),
            201, "create project",
        )
    with report.stage("create_connection"):
        connection = _ok(
            stack.api.post(
                "/api/v1/connections",
                json={
                    "name": f"pipeline-muse2api-{uuid.uuid4().hex[:6]}",
                    "provider_type": "muse2api",
                    "base_url": base_url,
                    "api_key": api_key,
                    "timeout_seconds": 60,
                    "max_concurrency": 1,
                },
            ),
            201, "create connection",
        )
    assert connection["provider_type"] == "muse2api"  # never the fabricating mock provider
    assert connection["base_url"].rstrip("/") == base_url.rstrip("/")
    assert api_key not in connection["api_key_masked"]
    return project["id"], connection


def _probe_connection(stack: Stack, report: RunReport, connection_id: str, model: str) -> None:
    with report.stage("probe_connection"):
        probed = _ok(stack.api.post(f"/api/v1/connections/{connection_id}/test", timeout=60.0), 200, "probe")
    assert probed["provider_type"] == "muse2api"
    assert probed["health_state"] == "healthy", (
        f"gateway probe is {probed['health_state']}: {probed['last_error_redacted']}"
    )
    models = [item["model_id"] for item in probed["capabilities_snapshot"].get("models", [])]
    assert model in models, f"gateway does not list video model {model!r} (listed: {sorted(models)})"
    report.data["probe"] = {"health_state": probed["health_state"], "latency_ms": probed["latency_ms"]}


def _import_single_shot(stack: Stack, report: RunReport, project_id: str) -> str:
    with report.stage("import_script"):
        _ok(
            stack.api.post(
                f"/api/v1/projects/{project_id}/scripts/import",
                json={"raw_content": SCRIPT, "auto_apply_proposal": True},
            ),
            201, "import script",
        )
        shots = _ok(stack.api.get(f"/api/v1/projects/{project_id}/shots"), 200, "list shots")
    assert len(shots) == 1, f"expected exactly one shot, got {len(shots)}"
    assert shots[0]["duration_seconds"] == REQUESTED_DURATION_SECONDS
    return shots[0]["id"]


def _enqueue_video(stack: Stack, shot_id: str, connection_id: str, model: str, max_polls: int) -> dict[str, Any]:
    body = _ok(
        stack.api.post(
            "/api/v1/queue/tasks",
            json={
                "shot_id": shot_id,
                "connection_id": connection_id,
                "task_type": "video",
                "model_id": model,
                "max_polls": max_polls,
            },
        ),
        201, "enqueue video task",
    )
    assert body["created_new"] is True and body["state"] == "queued"
    return body


def _wait_task_terminal(
    stack: Stack, project_id: str, task_id: str, timeout: float, *, poll_every: float
) -> dict[str, Any]:
    """Wait for the task to leave RUNNING/QUEUED; cancel it (stop paying) on any abnormal exit."""
    deadline = time.monotonic() + timeout
    task: dict[str, Any] = {}
    try:
        while time.monotonic() < deadline:
            task = stack.task(project_id, task_id)
            state = task["state"]
            if state == "succeeded" or state in TERMINAL_FAIL_STATES:
                return task
            if state == "awaiting_input":
                pending = task.get("pending_input") or {}
                raise AssertionError(
                    "Task is awaiting operator input (canceled to stop spending): "
                    f"{pending.get('kind')}: {str(pending.get('text'))[:300]} options={pending.get('options')}"
                )
            time.sleep(poll_every)
        raise AssertionError(
            f"Task did not finish within {timeout:g}s (state={task.get('state')}, polls={task.get('poll_count')}); "
            "canceled to stop spending."
        )
    except BaseException:
        _cancel_quietly(stack, task_id)
        raise


def _failure_text(task: dict[str, Any]) -> str:
    return (
        f"state={task['state']} category={task['error_category']} retryable={task['retryable']} "
        f"message={task['error_message_redacted']!r} history_tail={task['history_log'][-3:]}"
    )


def _wait_export(stack: Stack, project_id: str, export_id: str, timeout: float) -> dict[str, Any]:
    def check() -> dict[str, Any] | None:
        job = _ok(
            stack.api.get(f"/api/v1/projects/{project_id}/timeline/exports/{export_id}"), 200, "poll export"
        )
        if job["state"] == "succeeded":
            return job
        if job["state"] in ("failed", "canceled"):
            raise AssertionError(f"Export ended {job['state']}: {job.get('message')}")
        return None

    return stack.wait_for(check, timeout, f"export {export_id} to succeed", interval=0.5)


def _keep_media(out_dir: Path, name: str, data: bytes) -> None:
    """Keep generated media next to the report: a paid video must survive a later failure.

    The harness deletes its throwaway media root, so without this a run that fails after the
    (paid) generation would throw the video away. The report directory is git-ignored.
    """
    target = out_dir / "media"
    target.mkdir(parents=True, exist_ok=True)
    (target / name).write_bytes(data)


def _all_assets_are_real(stack: Stack, assets: dict[str, dict[str, Any]]) -> None:
    """No zero-byte or placeholder media anywhere; recorded size/hash match the file on disk."""
    assert assets, "no assets were recorded"
    for asset_id, row in assets.items():
        path = stack.media_root / row["storage_rel_path"]
        content = path.read_bytes()
        assert row["size_bytes"] > 0 and len(content) == row["size_bytes"], f"asset {asset_id} size mismatch"
        assert sha256_hex(content) == row["sha256"], f"asset {asset_id} hash mismatch"
        assert PLACEHOLDER_MP4 not in content, f"asset {asset_id} contains placeholder media"
        if row["mime_type"].startswith("video/"):
            assert ffprobe_summary(path)["has_video"], f"asset {asset_id} has no decodable video stream"
        else:
            validate_png(content)


# ----------------------------------------------------------------------------- tests


def test_full_pipeline_generates_assembles_and_exports_real_video(stack: Stack, video_bytes: bytes) -> None:
    """Real flow end to end; offline fake gateway or (opt-in, paid) a real muse2api gateway."""
    base_url, api_key = _gateway_url_and_key(stack)
    report = RunReport(mode=CONFIG.mode)
    report.data.update(
        {
            "gateway_host": CONFIG.gateway_host if CONFIG.is_live else "127.0.0.1 (in-process fake)",
            "model": CONFIG.video_model,
            "requested_duration_seconds": REQUESTED_DURATION_SECONDS,
            "payload_profile": PIPELINE_ENV["MUSE2API_VIDEO_PAYLOAD_PROFILE"],
            "payload_size": PIPELINE_ENV["MUSE2API_VIDEO_SIZE"],
            "result": "failed",
        }
    )
    task_id: str | None = None
    out_dir = resolve_report_dir(os.environ, CONFIG.mode)  # once: report and kept media share it
    keep_media = CONFIG.is_live or os.environ.get("LIVE_E2E_KEEP_MEDIA") == "1"
    try:
        try:
            ready = httpx.get(f"{base_url}/readyz", timeout=10.0)
            report.data["gateway_readyz"] = public_readyz_fields(ready.json()) if ready.status_code == 200 else {
                "http_status": ready.status_code
            }
        except (httpx.HTTPError, ValueError) as exc:
            report.data["gateway_readyz"] = {"error": type(exc).__name__}
        if CONFIG.is_live:
            readyz = report.data["gateway_readyz"]
            assert readyz.get("ready") is True and readyz.get("accounts_available", 0) >= 1, (
                f"gateway is not ready for a paid run (public /readyz fields: {readyz})"
            )

        project_id, connection = _create_project_and_connection(stack, report, base_url=base_url, api_key=api_key)
        _probe_connection(stack, report, connection["id"], CONFIG.video_model)
        shot_id = _import_single_shot(stack, report, project_id)

        # ---- generate: worker dispatches, polls and downloads through the real adapter ----
        max_polls = min(500, int(CONFIG.timeout_seconds / 10) + 30)
        started = time.perf_counter()
        task = _enqueue_video(stack, shot_id, connection["id"], CONFIG.video_model, max_polls)
        task_id = task["id"]
        final = _wait_task_terminal(
            stack, project_id, task_id, CONFIG.timeout_seconds, poll_every=5.0 if CONFIG.is_live else 0.5
        )
        report.stages["generation"] = round(time.perf_counter() - started, 3)
        assert final["state"] == "succeeded", _failure_text(final)
        assert final["attempt_count"] == 1, "exactly one dispatch is allowed (one paid video)"
        assert final["external_task_id"] and not final["external_task_id"].startswith("image:")
        assert final["result_asset_id"] and final["take_id"]
        report.data["task"] = {
            "task_id": task_id,
            "external_task_id": final["external_task_id"],
            "attempt_count": final["attempt_count"],
            "poll_count": final["poll_count"],
        }
        # A step job can outlive the task: the per-minute recovery cron may schedule one while the
        # final step is still downloading (state still RUNNING). It is stale (schedule token) and
        # exits without polling or dispatching, but it is deferred by the poll backoff, which
        # against a real gateway grows to ~60 s. Wait for it to drain, then check nothing changed.
        stack.wait_for(
            lambda: not stack.step_jobs(task_id),
            150 if CONFIG.is_live else 15,
            "no pending step jobs",
        )
        settled = stack.task(project_id, task_id)
        assert settled["state"] == "succeeded" and settled["attempt_count"] == 1, (
            "a stale step job must not re-dispatch or change a finished task: "
            f"state={settled['state']} attempt_count={settled['attempt_count']}"
        )

        if not CONFIG.is_live:
            gateway = stack.gateway
            assert isinstance(gateway, FakeVideoGateway)
            posts = gateway.posts_for(final["idempotency_key"])
            assert len(posts) == 1, "the worker must dispatch exactly once"
            sent = posts[0]["body"]
            assert sent["model"] == CONFIG.video_model and sent["duration"] == REQUESTED_DURATION_SECONDS
            assert sent["size"] == "16:9" and "image" not in sent and "first_frame_image" not in sent
            assert gateway.unauthorized_requests == 0
            assert not any("/v1/images" in path for path in gateway.paths_seen)

        # ---- take, asset, frames ----
        takes = _ok(stack.api.get(f"/api/v1/queue/shots/{shot_id}/takes"), 200, "list takes")
        assert len(takes) == 1, f"expected exactly one take, got {len(takes)}"
        take = takes[0]
        assert take["id"] == final["take_id"] and take["asset_id"] == final["result_asset_id"]
        assert take["first_frame_asset_id"] and take["last_frame_asset_id"]
        assets = _db_assets(stack, project_id)
        video_row = assets[take["asset_id"]]
        assert video_row["mime_type"] == "video/mp4" and video_row["size_bytes"] > 0

        with report.stage("verify_take_media"):
            clip_bytes = _download(stack, take["asset_id"])
            if keep_media:
                _keep_media(out_dir, "generated-clip.mp4", clip_bytes)
            assert len(clip_bytes) == video_row["size_bytes"]
            assert sha256_hex(clip_bytes) == video_row["sha256"], "downloaded bytes differ from the recorded sha256"
            assert clip_bytes[4:8] == b"ftyp" and PLACEHOLDER_MP4 not in clip_bytes
            clip_path = stack.media_root / video_row["storage_rel_path"]
            clip_probe = ffprobe_summary(clip_path)
            assert clip_probe["has_video"], "generated clip has no video stream"
            actual = clip_probe["duration_seconds"]
            assert actual is not None and actual > 0
            tolerance = 1.5 if CONFIG.is_live else 0.5
            assert abs(actual - REQUESTED_DURATION_SECONDS) <= tolerance, (
                f"clip lasts {actual:.3f}s, requested {REQUESTED_DURATION_SECONDS}s (tolerance {tolerance}s)"
            )
            if not CONFIG.is_live:
                assert clip_bytes == video_bytes  # the worker stored what the gateway served
            frames: dict[str, Any] = {}
            for label, asset_id in (("first", take["first_frame_asset_id"]), ("last", take["last_frame_asset_id"])):
                frame_bytes = _download(stack, asset_id)
                width, height = validate_png(frame_bytes)
                frame_row = assets[asset_id]
                assert frame_row["mime_type"] == "image/png"
                assert sha256_hex(frame_bytes) == frame_row["sha256"]
                assert (width, height) == (clip_probe["video"]["width"], clip_probe["video"]["height"])
                frames[label] = {
                    "asset_id": asset_id, "width": width, "height": height,
                    "size_bytes": len(frame_bytes), "sha256": frame_row["sha256"],
                }
        report.data["actual_clip_duration_seconds"] = actual
        report.data["clip"] = {
            "asset_id": take["asset_id"], "take_id": take["id"], "size_bytes": len(clip_bytes),
            "sha256": video_row["sha256"], "ffprobe": clip_probe,
        }
        report.data["frames"] = frames

        # ---- select, assemble, export ----
        with report.stage("select_take"):
            selected = _ok(
                stack.api.post(f"/api/v1/queue/shots/{shot_id}/takes/{take['id']}/select"), 200, "select take"
            )
        assert selected["selected_take_id"] == take["id"]

        with report.stage("assemble_timeline"):
            timeline = _ok(
                stack.api.post(
                    f"/api/v1/projects/{project_id}/timeline/assemble",
                    json={"name": "Pipeline E2E cut", "allow_missing_shots": False},
                ),
                201, "assemble timeline",
            )
        assert timeline["clip_count"] == 1
        (clip,) = timeline["manifest"]["video_clips"]
        assert clip["take_id"] == take["id"] and clip["asset_id"] == take["asset_id"]
        planned = timeline["total_duration_seconds"]

        with report.stage("export"):
            launched = _ok(
                stack.api.post(f"/api/v1/projects/{project_id}/timeline/exports", json={}), 202, "launch export"
            )
            export = _wait_export(stack, project_id, launched["export_id"], 300)
        assert export["output_asset_id"], "export succeeded without an output asset"

        with report.stage("verify_export"):
            output_bytes = _download(stack, export["output_asset_id"])
            if keep_media:
                _keep_media(out_dir, "exported.mp4", output_bytes)
            assets = _db_assets(stack, project_id)
            out_row = assets[export["output_asset_id"]]
            assert out_row["mime_type"] == "video/mp4" and len(output_bytes) == out_row["size_bytes"] > 0
            assert sha256_hex(output_bytes) == out_row["sha256"]
            assert output_bytes[4:8] == b"ftyp" and PLACEHOLDER_MP4 not in output_bytes
            out_probe = ffprobe_summary(stack.media_root / out_row["storage_rel_path"])
            assert out_probe["has_video"], "exported MP4 has no video stream"
            exported = out_probe["duration_seconds"]
            # The exporter renders the planned (trimmed) timeline: compare with what it was told.
            expected = min(actual, planned)
            assert exported is not None and abs(exported - expected) <= 0.5, (
                f"export lasts {exported}s, expected about {expected:.3f}s (clip {actual:.3f}s, planned {planned}s)"
            )
            assert export["ffprobe_verification"], "export did not record its ffprobe verification"
            assert set(assets) == {
                take["asset_id"], take["first_frame_asset_id"], take["last_frame_asset_id"], export["output_asset_id"],
            }, "unexpected extra assets were created"
            _all_assets_are_real(stack, assets)
        report.data["export"] = {
            "export_id": launched["export_id"], "output_asset_id": export["output_asset_id"],
            "size_bytes": len(output_bytes), "sha256": out_row["sha256"], "ffprobe": out_probe,
            "resolution": export["resolution"], "fps": export["fps"],
            "planned_timeline_seconds": planned,
        }
        report.data["result"] = "passed"
    except BaseException as exc:
        if task_id is not None:
            _cancel_quietly(stack, task_id)  # no-op for finished tasks, stops a running paid one
        message = redact(f"{type(exc).__name__}: {exc}", *KNOWN_SECRETS)
        report.data["error"] = message[:4000]
        if isinstance(exc, Exception):
            raise AssertionError(message) from None  # no chained traceback with raw values
        raise
    finally:
        md_path, _json_path = report.write(out_dir, *KNOWN_SECRETS)
        print(f"\n[pipeline-e2e] {report.data['result']}; report written to {md_path.parent}")


@pytest.mark.skipif(CONFIG.is_live, reason="offline negative control: never sends placeholder media to a paid gateway")
def test_negative_control_placeholder_video_is_rejected_not_accepted(stack: Stack) -> None:
    """The harness really checks media: the mock driver's placeholder bytes must never succeed.

    The adapter's signature check lets ``....ftypmp42mock`` through (it has an ``ftyp`` header),
    then the worker's ffprobe verification rejects it: the task ends FAILED with
    ``invalid_request``, no take/asset is stored and no timeline can be exported.
    """
    base_url, api_key = _gateway_url_and_key(stack)
    report = RunReport(mode="offline-negative")
    project_id, connection = _create_project_and_connection(stack, report, base_url=base_url, api_key=api_key)
    shot_id = _import_single_shot(stack, report, project_id)
    task = _enqueue_video(stack, shot_id, connection["id"], FakeVideoGateway.PLACEHOLDER_MODEL, max_polls=60)

    final = _wait_task_terminal(stack, project_id, task["id"], 120, poll_every=0.5)

    assert final["state"] == "failed", _failure_text(final)
    assert final["error_category"] == "invalid_request", _failure_text(final)
    assert "FFprobe" in (final["error_message_redacted"] or ""), _failure_text(final)
    assert final["result_asset_id"] is None and final["take_id"] is None
    assert _ok(stack.api.get(f"/api/v1/queue/shots/{shot_id}/takes"), 200, "list takes") == []
    assert _db_assets(stack, project_id) == {}, "placeholder media must not be stored as an asset"
    assert not list((stack.media_root / project_id).rglob("*.mp4")), "placeholder file left on disk"
    # Nothing to assemble: strict assembly is refused and no export can be launched.
    strict = stack.api.post(
        f"/api/v1/projects/{project_id}/timeline/assemble", json={"allow_missing_shots": False}
    )
    assert strict.status_code == 422, strict.text
    loose = _ok(
        stack.api.post(f"/api/v1/projects/{project_id}/timeline/assemble", json={}), 201, "assemble empty"
    )
    assert loose["clip_count"] == 0
    launch = stack.api.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})
    assert launch.status_code != 201 and launch.status_code in (202, 404, 409, 422), launch.text
    if launch.status_code == 202:
        # An empty timeline may be queued, but the worker must fail it and create no output.
        def failed_job() -> dict[str, Any] | None:
            job = _ok(
                stack.api.get(f"/api/v1/projects/{project_id}/timeline/exports/{launch.json()['export_id']}"),
                200, "poll export",
            )
            assert job["state"] != "succeeded", "an export of placeholder media must never succeed"
            return job if job["state"] == "failed" else None

        job = stack.wait_for(failed_job, 60, "the empty export to fail", interval=0.5)
        assert not job.get("output_asset_id")
    assert _db_assets(stack, project_id) == {}, "no asset may exist after the rejected placeholder"
    assert isinstance(stack.gateway, FakeVideoGateway)
    assert len(stack.gateway.posts_for(task["idempotency_key"])) == 1
