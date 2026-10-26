"""POST /timeline/exports/{id}/cancel: API contract, race safety and a real FFmpeg cancel."""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import tempfile
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_export_cancel_test_"))

from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import get_db
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import Asset, Base, ExportJobRecord, ExportJobState
from muse_orchestrator.services.timeline_service import (
    ExportPlan,
    TimelineValidationService,
)
from muse_orchestrator.workers import queue_worker

MP4_PLACEHOLDER = b"\x00\x00\x00\x18ftypmp42" + b"placeholder, not decodable"
_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


@pytest.fixture
def real_ffmpeg() -> None:
    """Skip without FFmpeg on a dev machine, but fail (never skip) when CI requires it."""
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed; CI must install them.")
    pytest.skip("ffmpeg and ffprobe are not installed")


class _FakeArqPool:
    async def enqueue_job(self, function: str, *args: Any, **kwargs: Any) -> object:
        return object()


@dataclass
class Env:
    client: AsyncClient
    factory: async_sessionmaker[AsyncSession]


@pytest.fixture()
async def env() -> AsyncIterator[Env]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    previous_factory = queue_worker.AsyncSessionLocal
    queue_worker.AsyncSessionLocal = factory
    previous_pool = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _FakeArqPool()
    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield Env(ac, factory)
    app.dependency_overrides.clear()
    queue_worker.AsyncSessionLocal = previous_factory
    if previous_pool is None:
        if hasattr(app.state, "arq_pool"):
            delattr(app.state, "arq_pool")
    else:
        app.state.arq_pool = previous_pool
    await engine.dispose()


async def _launch_export(client: AsyncClient, name: str = "Cancel API") -> tuple[str, str]:
    """Create a project with one clip and launch an export; returns (project_id, export_id)."""
    project = await client.post("/api/v1/projects", json={"name": name})
    assert project.status_code == 201, project.text
    project_id = project.json()["id"]
    upload = await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": "video"},
        files={"file": ("clip.mp4", MP4_PLACEHOLDER, "video/mp4")},
    )
    assert upload.status_code == 201, upload.text
    assemble = await client.post(
        f"/api/v1/projects/{project_id}/timeline/assemble",
        json={
            "name": "Cut",
            "custom_clips": [
                {"asset_id": upload.json()["id"], "order_index": 1, "source_duration_seconds": 3.0}
            ],
        },
    )
    assert assemble.status_code == 201, assemble.text
    launch = await client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})
    assert launch.status_code == 202, launch.text
    return project_id, launch.json()["export_id"]


def _cancel_url(project_id: str, export_id: str) -> str:
    return f"/api/v1/projects/{project_id}/timeline/exports/{export_id}/cancel"


def _status_url(project_id: str, export_id: str) -> str:
    return f"/api/v1/projects/{project_id}/timeline/exports/{export_id}"


async def _set_state(env: Env, export_id: str, state: ExportJobState, **fields: Any) -> None:
    async with env.factory() as db:
        job = await db.get(ExportJobRecord, export_id)
        assert job is not None
        job.state = state
        for key, value in fields.items():
            setattr(job, key, value)
        await db.commit()


async def _stored_state(env: Env, export_id: str) -> ExportJobState:
    async with env.factory() as db:
        state = await StudioRepository(db).get_export_job_state(export_id)
    assert state is not None
    return state


async def _asset_count(env: Env, project_id: str) -> int:
    async with env.factory() as db:
        result = await db.execute(
            select(func.count())
            .select_from(Asset)
            .where(Asset.project_id == project_id, Asset.filename.like("%exp_%"))
        )
        return int(result.scalar_one())


# --- API contract ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cancel_queued_export_returns_canceled_and_worker_skips_it(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, export_id = await _launch_export(env.client)

    response = await env.client.post(_cancel_url(project_id, export_id))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["export_id"] == export_id
    assert body["state"] == "canceled"
    assert "canceled" in body["message"]
    assert "output_asset_id" not in body and "download_url" not in body
    polled = await env.client.get(_status_url(project_id, export_id))
    assert polled.json()["state"] == "canceled"
    async with env.factory() as db:
        job = await db.get(ExportJobRecord, export_id)
        assert job is not None and job.finished_at is not None

    rendered: list[str] = []

    def fail_if_rendered(**_kwargs: Any) -> None:
        rendered.append("called")
        raise AssertionError("a canceled export must not be rendered")

    monkeypatch.setattr(TimelineValidationService, "render_and_probe_mp4", fail_if_rendered)
    result = await queue_worker.process_export_job({}, export_id)
    assert result["state"] == "canceled"
    assert rendered == []
    assert await _stored_state(env, export_id) == ExportJobState.CANCELED


@pytest.mark.asyncio
async def test_cancel_is_idempotent(env: Env) -> None:
    project_id, export_id = await _launch_export(env.client)

    first = await env.client.post(_cancel_url(project_id, export_id))
    second = await env.client.post(_cancel_url(project_id, export_id))

    assert first.status_code == 200 and second.status_code == 200
    assert second.json()["state"] == "canceled"
    assert second.json() == first.json()


@pytest.mark.asyncio
@pytest.mark.parametrize("state", [ExportJobState.SUCCEEDED, ExportJobState.FAILED])
async def test_cancel_of_finished_export_is_409_and_keeps_state(env: Env, state: ExportJobState) -> None:
    project_id, export_id = await _launch_export(env.client)
    await _set_state(env, export_id, state)

    response = await env.client.post(_cancel_url(project_id, export_id))

    assert response.status_code == 409, response.text
    body = response.json()
    assert body["category"] == "export_already_finished"
    assert body["retryable"] is False
    assert state.value in body["detail"]
    assert await _stored_state(env, export_id) == state


@pytest.mark.asyncio
async def test_cancel_unknown_or_foreign_export_is_404(env: Env) -> None:
    project_id, export_id = await _launch_export(env.client, "Mine")
    other = await env.client.post("/api/v1/projects", json={"name": "Other"})
    other_id = other.json()["id"]

    foreign = await env.client.post(_cancel_url(other_id, export_id))
    unknown = await env.client.post(_cancel_url(project_id, "exp_does_not_exist"))

    assert foreign.status_code == 404 and unknown.status_code == 404
    assert foreign.json()["category"] == "not_found"
    assert await _stored_state(env, export_id) == ExportJobState.QUEUED


@pytest.mark.asyncio
async def test_cancel_requires_the_admin_token(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, export_id = await _launch_export(env.client)
    monkeypatch.setattr(settings, "studio_admin_token", "a-real-token")

    missing = await env.client.post(_cancel_url(project_id, export_id))
    wrong = await env.client.post(_cancel_url(project_id, export_id), headers={"X-Studio-Admin-Token": "nope"})
    allowed = await env.client.post(
        _cancel_url(project_id, export_id), headers={"X-Studio-Admin-Token": "a-real-token"}
    )

    assert missing.status_code == 401 and wrong.status_code == 401
    assert allowed.status_code == 200 and allowed.json()["state"] == "canceled"


@pytest.mark.asyncio
async def test_cancel_running_export_without_a_live_runner_still_ends_canceled(env: Env) -> None:
    """After a worker restart nothing renders the RUNNING row; cancel must not hang or fail."""
    project_id, export_id = await _launch_export(env.client)
    await _set_state(env, export_id, ExportJobState.RUNNING)

    response = await env.client.post(_cancel_url(project_id, export_id))

    assert response.status_code == 200, response.text
    assert response.json()["state"] == "canceled"
    # The stale-RUNNING sweep (ADR-009 recovery) leaves a canceled job alone.
    async with env.factory() as db:
        assert await queue_worker.fail_stale_running_export_jobs(db) == 0
    assert await _stored_state(env, export_id) == ExportJobState.CANCELED


# --- races between the worker and a cancel ---------------------------------------------------


@pytest.mark.asyncio
async def test_cancel_landing_while_the_render_finishes_registers_no_asset(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, export_id = await _launch_export(env.client)
    rendered: list[str] = []

    def fake_render(*, output_dir: str, export_id: str, **_kwargs: Any) -> tuple[Any, ...]:
        os.makedirs(output_dir, exist_ok=True)
        path = os.path.join(output_dir, f"{export_id}.mp4")
        Path(path).write_bytes(b"rendered")
        rendered.append(path)
        return path, 8, "a" * 64, ["ffmpeg"], {"valid": True}

    original_persist = StudioRepository.create_export_result

    async def cancel_then_persist(self: StudioRepository, asset: Asset, job: ExportJobRecord) -> Any:
        # The user's cancel commits after the render verified but before the result is stored.
        cancel = await env.client.post(_cancel_url(project_id, export_id))
        assert cancel.status_code == 200, cancel.text
        return await original_persist(self, asset, job)

    monkeypatch.setattr(TimelineValidationService, "render_and_probe_mp4", fake_render)
    monkeypatch.setattr(StudioRepository, "create_export_result", cancel_then_persist)

    result = await queue_worker.process_export_job({}, export_id)

    assert result["state"] == "canceled"
    assert rendered and not os.path.exists(rendered[0])
    assert await _stored_state(env, export_id) == ExportJobState.CANCELED
    assert await _asset_count(env, project_id) == 0
    polled = await env.client.get(_status_url(project_id, export_id))
    assert "output_asset_id" not in polled.json()


@pytest.mark.asyncio
async def test_worker_failure_write_never_replaces_a_cancel(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, export_id = await _launch_export(env.client)

    def failing_render(**_kwargs: Any) -> None:
        raise RuntimeError("boom")

    original_update = StudioRepository.update_export_job

    async def cancel_then_update(self: StudioRepository, job: ExportJobRecord, **kwargs: Any) -> Any:
        if job.state == ExportJobState.FAILED:
            await env.client.post(_cancel_url(project_id, export_id))
        return await original_update(self, job, **kwargs)

    monkeypatch.setattr(TimelineValidationService, "render_and_probe_mp4", failing_render)
    monkeypatch.setattr(StudioRepository, "update_export_job", cancel_then_update)

    result = await queue_worker.process_export_job({}, export_id)

    assert result["state"] == "canceled"
    assert await _stored_state(env, export_id) == ExportJobState.CANCELED


@pytest.mark.asyncio
async def test_cancel_of_a_job_the_worker_already_finished_is_409(env: Env) -> None:
    project_id, export_id = await _launch_export(env.client)
    result = await queue_worker.process_export_job({}, export_id)  # placeholder clip -> FAILED
    assert result["state"] == "failed"

    response = await env.client.post(_cancel_url(project_id, export_id))

    assert response.status_code == 409
    assert await _stored_state(env, export_id) == ExportJobState.FAILED


# --- real FFmpeg ----------------------------------------------------------------------------


def _ffmpeg_processes_for(token: str) -> list[str]:
    # `-ww` disables width truncation: without it procps cuts long command lines at 80 columns
    # when COLUMNS is set (as under pytest), hiding the output path at the end of FFmpeg's argv.
    listing = subprocess.run(
        ["ps", "-ww", "-eo", "pid=,args="], capture_output=True, text=True, check=True
    ).stdout
    return [line for line in listing.splitlines() if token in line and "ffmpeg" in line]


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_ffmpeg")
async def test_cancel_stops_a_running_ffmpeg_render_and_removes_output(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, export_id = await _launch_export(env.client)

    def slow_plan(cls: Any, clips: Any, output_path: str, fps: int, resolution: str, **_kw: Any) -> ExportPlan:
        # A real FFmpeg encode that would run for many minutes unless it is stopped.
        args = [
            "ffmpeg", "-nostdin", "-y",
            "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30",
            "-t", "3600", "-c:v", "libx264", "-preset", "slow", "-pix_fmt", "yuv420p", "-an",
            output_path,
        ]
        return ExportPlan(args=args, expected_duration=3600.0, width=640, height=360, fps=30)

    monkeypatch.setattr(TimelineValidationService, "build_export_plan", classmethod(slow_plan))
    monkeypatch.setattr(queue_worker, "_EXPORT_CANCEL_POLL_SECONDS", 0.1)
    out_path = Path(settings.media_root) / project_id / "exports" / f"{export_id}.mp4"

    job = asyncio.ensure_future(queue_worker.process_export_job({}, export_id))
    try:
        for _ in range(200):
            if _ffmpeg_processes_for(f"{export_id}.mp4") and out_path.exists():
                break
            await asyncio.sleep(0.05)
        assert _ffmpeg_processes_for(f"{export_id}.mp4"), "FFmpeg never started"
        assert await _stored_state(env, export_id) == ExportJobState.RUNNING

        response = await env.client.post(_cancel_url(project_id, export_id))
        assert response.status_code == 200, response.text
        assert response.json()["state"] == "canceled"

        result = await asyncio.wait_for(job, timeout=20)
    finally:
        if not job.done():
            job.cancel()

    assert result["state"] == "canceled"
    assert _ffmpeg_processes_for(f"{export_id}.mp4") == []
    assert not out_path.exists()
    assert await _stored_state(env, export_id) == ExportJobState.CANCELED
    assert await _asset_count(env, project_id) == 0
    polled = await env.client.get(_status_url(project_id, export_id))
    assert polled.json()["state"] == "canceled"
    assert "output_asset_id" not in polled.json()


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_ffmpeg")
async def test_cancel_stops_a_real_audio_mixing_render(
    env: Env, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The real plan (clip audio + looped music + amix/alimiter) is still killed on cancel."""
    clip_path, music_path = tmp_path / "long.mp4", tmp_path / "music.wav"
    base = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]
    subprocess.run(
        [*base, "-f", "lavfi", "-i", "testsrc=duration=30:size=160x120:rate=24",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=30", "-c:a", "aac", "-shortest",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip_path)],
        check=True, timeout=120,
    )
    subprocess.run([*base, "-f", "lavfi", "-i", "sine=frequency=330:duration=2", str(music_path)],
                   check=True, timeout=60)
    project = await env.client.post("/api/v1/projects", json={"name": "Cancel audio"})
    project_id = project.json()["id"]
    video = await env.client.post(
        "/api/v1/assets/upload", data={"project_id": project_id, "asset_type": "video"},
        files={"file": ("long.mp4", clip_path.read_bytes(), "video/mp4")},
    )
    music = await env.client.post(
        "/api/v1/assets/upload", data={"project_id": project_id},
        files={"file": ("music.wav", music_path.read_bytes(), "audio/wav")},
    )
    assert video.status_code == 201 and music.status_code == 201, music.text
    assemble = await env.client.post(
        f"/api/v1/projects/{project_id}/timeline/assemble",
        json={
            "custom_clips": [{"asset_id": video.json()["id"], "order_index": 1, "source_duration_seconds": 30.0}],
            "audio_tracks": [{"name": "Score", "asset_id": music.json()["id"]}],
        },
    )
    assert assemble.status_code == 201, assemble.text
    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})
    assert launch.status_code == 202, launch.text
    export_id = launch.json()["export_id"]

    real_plan = TimelineValidationService.build_export_plan.__func__
    plans: list[ExportPlan] = []

    def realtime_plan(cls: Any, *args: Any, **kwargs: Any) -> ExportPlan:
        plan = real_plan(cls, *args, **kwargs)
        # Read every input at native speed so the 30 s render is still running when cancelled.
        slowed: list[str] = []
        for arg in plan.args:
            if arg in ("-protocol_whitelist", "-f") and (not slowed or slowed[-1] != "-re"):
                slowed.append("-re")
            slowed.append(arg)
        plan.args = slowed
        plans.append(plan)
        return plan

    monkeypatch.setattr(TimelineValidationService, "build_export_plan", classmethod(realtime_plan))
    monkeypatch.setattr(queue_worker, "_EXPORT_CANCEL_POLL_SECONDS", 0.1)
    out_path = Path(settings.media_root) / project_id / "exports" / f"{export_id}.mp4"

    job = asyncio.ensure_future(queue_worker.process_export_job({}, export_id))
    try:
        for _ in range(200):
            if _ffmpeg_processes_for(f"{export_id}.mp4"):
                break
            await asyncio.sleep(0.05)
        assert _ffmpeg_processes_for(f"{export_id}.mp4"), "FFmpeg never started"
        response = await env.client.post(_cancel_url(project_id, export_id))
        assert response.status_code == 200, response.text
        result = await asyncio.wait_for(job, timeout=20)
    finally:
        if not job.done():
            job.cancel()

    graph = plans[0].args[plans[0].args.index("-filter_complex") + 1]
    assert "amix=" in graph and "[0:a:0]atrim" in graph and "-stream_loop" in plans[0].args
    assert result["state"] == "canceled"
    assert _ffmpeg_processes_for(f"{export_id}.mp4") == []
    assert not out_path.exists()
    assert await _asset_count(env, project_id) == 0  # no export asset registered
