"""Export audio through the API: launch snapshot, unsupported_features, worker hand-off,
in-use protection, backup stripping and source_has_audio in the assembled manifest."""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_export_audio_api_test_"))

from muse_orchestrator.core.config import settings
from muse_orchestrator.core.database import get_db
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import Base, ExportJobRecord
from muse_orchestrator.services import backup_service
from muse_orchestrator.services.timeline_service import ExportAudioTrack, TimelineValidationService
from muse_orchestrator.workers import queue_worker

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"export-audio-test"
MP4_PLACEHOLDER = b"\x00\x00\x00\x18ftypmp42" + b"placeholder, not decodable"
_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


@pytest.fixture
def real_ffmpeg() -> None:
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed; CI must install them.")
    pytest.skip("ffmpeg and ffprobe are not installed")


needs_ffmpeg = pytest.mark.usefixtures("real_ffmpeg")


class _FakeArqPool:
    async def enqueue_job(self, function: str, *args: Any, **kwargs: Any) -> object:
        return object()


@dataclass
class Env:
    client: AsyncClient
    factory: async_sessionmaker[AsyncSession]


@pytest.fixture()
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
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


def _ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args], check=True, timeout=60)


def _video_bytes(tmp_path: Path, name: str, *, tone: bool) -> bytes:
    path = tmp_path / name
    args = ["-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=24"]
    if tone:
        args += ["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", "-shortest"]
    _ffmpeg(*args, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path))
    return path.read_bytes()


def _wav_bytes(tmp_path: Path) -> bytes:
    path = tmp_path / "bgm.wav"
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=330:duration=2", str(path))
    return path.read_bytes()


async def _project(client: AsyncClient) -> str:
    response = await client.post("/api/v1/projects", json={"name": "Export audio"})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _upload(client: AsyncClient, project_id: str, filename: str, content: bytes, mime: str) -> dict:
    response = await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": "video" if mime.startswith("video/") else "reference"},
        files={"file": (filename, content, mime)},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _assemble(client: AsyncClient, project_id: str, clips: list[dict], audio_tracks: list[dict]) -> dict:
    response = await client.post(
        f"/api/v1/projects/{project_id}/timeline/assemble",
        json={"name": "Cut", "custom_clips": clips, "audio_tracks": audio_tracks},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _clip(asset_id: str, order: int = 1, duration: float = 2.0, **extra: Any) -> dict:
    return {"asset_id": asset_id, "order_index": order, "source_duration_seconds": duration, **extra}


async def _snapshot(env: Env, export_id: str) -> dict:
    async with env.factory() as db:
        job = await db.get(ExportJobRecord, export_id)
        assert job is not None
        return dict(job.manifest_snapshot_json or {})


async def _audio_project(env: Env, tmp_path: Path) -> tuple[str, dict, dict]:
    project_id = await _project(env.client)
    video = await _upload(env.client, project_id, "clip.mp4", MP4_PLACEHOLDER, "video/mp4")
    audio = await _upload(env.client, project_id, "bgm.wav", _wav_bytes(tmp_path), "audio/wav")
    assert audio["asset_type"] == "audio"
    return project_id, video, audio


# --- launch ------------------------------------------------------------------------------------


@needs_ffmpeg
async def test_launch_snapshots_resolved_audio_and_reports_only_what_is_not_rendered(
    env: Env, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, video, audio = await _audio_project(env, tmp_path)
    await _assemble(
        env.client, project_id, [_clip(video["id"], volume=0.5, fade_in_seconds=0.25, fade_out_seconds=0.5)],
        [
            {"name": "Score", "asset_id": audio["id"], "volume": 0.6, "fade_in_seconds": 0.5, "fade_out_seconds": 1.0},
            {"name": "Muted take", "asset_id": audio["id"], "muted": True},
            {"name": "Placeholder voice-over", "track_type": "voice_over"},  # no asset yet
            {"name": "Muted placeholder", "muted": True},
        ],
    )

    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})

    assert launch.status_code == 202, launch.text
    body = launch.json()
    # Clip audio and the music track are rendered now; only the asset-less, unmuted track is not.
    assert body["unsupported_features"] == ["audio_track_without_asset"]
    snapshot = await _snapshot(env, body["export_id"])
    resolved = snapshot["resolved_audio_tracks"]
    assert len(resolved) == 1  # muted tracks are skipped
    assert resolved[0]["volume"] == 0.6
    assert (resolved[0]["fade_in"], resolved[0]["fade_out"]) == (0.5, 1.0)
    assert Path(resolved[0]["path"]).resolve().is_relative_to(Path(settings.media_root).resolve())
    clip = snapshot["resolved_clips"][0]
    assert (clip["volume"], clip["fade_in"], clip["fade_out"]) == (0.5, 0.25, 0.5)

    captured: dict[str, Any] = {}

    def fake_render(*, output_dir: str, export_id: str, resolution: str, **kwargs: Any):
        captured.update(kwargs)
        os.makedirs(output_dir, exist_ok=True)
        out_path = os.path.join(output_dir, f"{export_id}.mp4")
        data = b"\x00\x00\x00\x18ftypmp42" + b"rendered"
        Path(out_path).write_bytes(data)
        probe = {"valid": True, "probed_by": "unit_test", "width": 1, "height": 1}
        return out_path, len(data), hashlib.sha256(data).hexdigest(), ["ffmpeg"], probe

    monkeypatch.setattr(TimelineValidationService, "render_and_probe_mp4", fake_render)
    result = await queue_worker.process_export_job({}, body["export_id"])

    assert result["state"] == "succeeded"
    assert captured["audio_tracks"] == [ExportAudioTrack(**resolved[0])]
    assert captured["clips"][0].volume == 0.5


async def test_launch_without_audio_tracks_reports_nothing_unsupported(env: Env) -> None:
    project_id = await _project(env.client)
    video = await _upload(env.client, project_id, "clip.mp4", MP4_PLACEHOLDER, "video/mp4")
    await _assemble(env.client, project_id, [_clip(video["id"])], [])

    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})

    assert launch.status_code == 202, launch.text
    assert launch.json()["unsupported_features"] == []
    assert (await _snapshot(env, launch.json()["export_id"]))["resolved_audio_tracks"] == []


async def test_launch_rejects_a_track_that_points_at_a_non_audio_asset(env: Env) -> None:
    project_id = await _project(env.client)
    video = await _upload(env.client, project_id, "clip.mp4", MP4_PLACEHOLDER, "video/mp4")
    image = await _upload(env.client, project_id, "frame.png", PNG_BYTES, "image/png")
    await _assemble(env.client, project_id, [_clip(video["id"])], [{"name": "Not music", "asset_id": image["id"]}])

    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})

    assert launch.status_code == 422
    assert "audio track #1" in launch.json()["detail"]


@needs_ffmpeg
async def test_launch_rejects_a_track_whose_file_is_gone(env: Env, tmp_path: Path) -> None:
    project_id, video, audio = await _audio_project(env, tmp_path)
    await _assemble(env.client, project_id, [_clip(video["id"])], [{"name": "Score", "asset_id": audio["id"]}])
    for path in Path(settings.media_root).rglob(f"{audio['sha256'][:12]}_*"):
        path.unlink()

    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})

    assert launch.status_code == 422
    assert "audio track #1" in launch.json()["detail"]


# --- worker ------------------------------------------------------------------------------------


async def test_worker_refuses_an_audio_path_outside_media_root(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await _project(env.client)
    video = await _upload(env.client, project_id, "clip.mp4", MP4_PLACEHOLDER, "video/mp4")
    await _assemble(env.client, project_id, [_clip(video["id"])], [])
    export_id = (await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})).json()["export_id"]
    async with env.factory() as db:
        job = await db.get(ExportJobRecord, export_id)
        job.manifest_snapshot_json = {
            **job.manifest_snapshot_json,
            "resolved_audio_tracks": [{"path": "/etc/passwd", "volume": 1.0, "fade_in": 0.0, "fade_out": 0.0}],
        }
        await db.commit()
    calls: list[Any] = []
    monkeypatch.setattr(TimelineValidationService, "render_and_probe_mp4", lambda **kw: calls.append(kw))

    result = await queue_worker.process_export_job({}, export_id)

    assert result["state"] == "failed"
    assert calls == []
    status = (await env.client.get(f"/api/v1/projects/{project_id}/timeline/exports/{export_id}")).json()
    assert "MEDIA_ROOT" in status["message"]


# --- asset in use / backup ---------------------------------------------------------------------


@needs_ffmpeg
async def test_audio_asset_of_an_active_export_cannot_be_deleted(env: Env, tmp_path: Path) -> None:
    project_id, video, audio = await _audio_project(env, tmp_path)
    await _assemble(env.client, project_id, [_clip(video["id"])], [{"name": "Score", "asset_id": audio["id"]}])
    launch = await env.client.post(f"/api/v1/projects/{project_id}/timeline/exports", json={})
    assert launch.status_code == 202

    response = await env.client.delete(f"/api/v1/assets/{audio['id']}", params={"force": "true"})

    assert response.status_code == 409
    assert launch.json()["export_id"] in response.json()["detail"]


def test_backup_never_trusts_resolved_audio_track_paths() -> None:
    assert "resolved_audio_tracks" in backup_service._UNTRUSTED_SNAPSHOT_KEYS
    stripped = backup_service._strip_untrusted_snapshot_keys(
        {"resolved_audio_tracks": [{"path": "/etc/passwd"}], "unsupported_features": []}
    )
    assert stripped == {"unsupported_features": []}


# --- source_has_audio in the assembled manifest --------------------------------------------------


@needs_ffmpeg
async def test_assemble_records_whether_each_source_has_audio(env: Env, tmp_path: Path) -> None:
    project_id = await _project(env.client)
    with_audio = await _upload(env.client, project_id, "a.mp4", _video_bytes(tmp_path, "a.mp4", tone=True), "video/mp4")
    without = await _upload(env.client, project_id, "b.mp4", _video_bytes(tmp_path, "b.mp4", tone=False), "video/mp4")
    placeholder = await _upload(env.client, project_id, "c.mp4", MP4_PLACEHOLDER, "video/mp4")

    assembled = await _assemble(
        env.client,
        project_id,
        [_clip(with_audio["id"], 1), _clip(without["id"], 2), _clip(placeholder["id"], 3)],
        [],
    )

    flags = [clip["source_has_audio"] for clip in assembled["manifest"]["video_clips"]]
    assert flags == [True, False, None]  # None: FFprobe could not read the source
    latest = (await env.client.get(f"/api/v1/projects/{project_id}/timeline")).json()
    assert [clip["source_has_audio"] for clip in latest["manifest"]["video_clips"]] == [True, False, None]
