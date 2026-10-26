from __future__ import annotations

import base64
import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

_TEMP_MEDIA_DIR = tempfile.mkdtemp(prefix="muse_fc_integration_test_")
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["MEDIA_ROOT"] = _TEMP_MEDIA_DIR

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Asset,
    Base,
    ProviderConnection,
    QueueTaskState,
    ShotGenerationState,
    ShotRecord,
    ShotTakeRecord,
)
from muse_orchestrator.providers.base import ProviderFailure  # noqa: E402
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter  # noqa: E402
from muse_orchestrator.services import generation_queue  # noqa: E402
from muse_orchestrator.services.generation_queue import GenerationQueueService  # noqa: E402


def require_ffmpeg():
    if shutil.which("ffmpeg") and shutil.which("ffprobe"):
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("ffmpeg and ffprobe are required (REQUIRE_FFMPEG=1)")
    pytest.skip("ffmpeg and ffprobe are not installed")


def _generate_test_video(path: Path, size: str = "96x64", rate: int = 6, duration: int = 2, seed: int = 1) -> bytes:
    """Generate a real decodable MP4 video with a moving pattern so first and last frames differ."""
    require_ffmpeg()
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"testsrc2=size={size}:rate={rate}:duration={duration}",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            str(path),
        ],
        check=True,
        timeout=30,
    )
    return path.read_bytes()


class _FakeArqPool:
    def __init__(self) -> None:
        self.jobs: list[tuple[str, tuple, dict]] = []

    async def enqueue_job(self, function: str, *args, **kwargs):
        self.jobs.append((function, args, kwargs))
        return object()

    async def aclose(self) -> None:
        return None


@pytest.fixture
async def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    require_ffmpeg()
    media_root = tmp_path / "media_root"
    media_root.mkdir()
    monkeypatch.setattr(settings, "media_root", str(media_root))
    monkeypatch.setattr(settings, "video_payload_profile", "compat")
    monkeypatch.setattr(generation_queue.random, "uniform", lambda _a, _b: 0.0)

    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _FakeArqPool()
    app.dependency_overrides[get_db] = override_get_db

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, media_root
    finally:
        app.dependency_overrides.clear()
        if previous_pool is None:
            if hasattr(app.state, "arq_pool"):
                delattr(app.state, "arq_pool")
        else:
            app.state.arq_pool = previous_pool
        await engine.dispose()


@pytest.mark.asyncio
async def test_frame_chaining_end_to_end_with_real_boundary_frames(env, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    client, maker, media_root = env

    # Generate 2 distinct real videos for Shot 1 (take 1 and take 2), and 1 for Shot 2
    video_s1_t1 = _generate_test_video(tmp_path / "s1_t1.mp4", duration=2)
    video_s1_t2 = _generate_test_video(tmp_path / "s1_t2.mp4", duration=3)
    video_s2_t1 = _generate_test_video(tmp_path / "s2_t1.mp4", duration=2)

    # Provider mock state
    dispatched_requests: list[dict[str, Any]] = []
    task_outcomes: dict[str, bytes] = {}

    def provider_mock_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if req.method == "POST" and url.endswith("/v1/videos"):
            import json
            body = json.loads(req.content.decode("utf-8"))
            dispatched_requests.append(body)
            task_id = f"task_{len(dispatched_requests)}"
            return httpx.Response(200, json={"id": task_id, "status": "running"})

        if req.method == "GET" and "/v1/videos/task_" in url:
            task_id = url.split("/")[-1]
            return httpx.Response(
                200,
                json={
                    "id": task_id,
                    "status": "succeeded",
                    "video_url": f"http://provider.test/download/{task_id}.mp4",
                },
            )

        if req.method == "GET" and ("/download/task_" in url or "/v1/media/task_" in url):
            task_id = url.split("/")[-1].replace(".mp4", "")
            data = task_outcomes.get(task_id, video_s1_t1)
            return httpx.Response(200, content=data, headers={"content-type": "video/mp4"})

        return httpx.Response(404, json={"detail": "not found"})

    def build_provider(conn: ProviderConnection, account: Any = None) -> Muse2ApiAdapter:
        return Muse2ApiAdapter(
            base_url=conn.base_url,
            api_key="sk-test",
            timeout=conn.timeout_seconds,
            transport=httpx.MockTransport(provider_mock_handler),
        )

    monkeypatch.setattr(generation_queue, "build_provider", build_provider)

    # 1. Create project, connection, import script with 2 connected shots
    p_res = await client.post("/api/v1/projects", json={"name": "Real Frame Chaining Movie"})
    assert p_res.status_code == 201
    proj_id = p_res.json()["id"]

    c_res = await client.post(
        "/api/v1/connections",
        json={
            "name": "muse2api-real-fc",
            "provider_type": "muse2api",
            "base_url": "http://provider.test",
            "api_key": "sk-test",
            "max_concurrency": 2,
        },
    )
    assert c_res.status_code in (200, 201)
    conn_id = c_res.json()["id"]

    script = """
SCENE 1: Sunset Cliff
SHOT 1: Hero walks to edge
- Action: Strides toward cliff
- Duration: 2.0
SHOT 2: Hero looks out over ocean
- Action: Camera pushes in over shoulder
- Duration: 2.0
"""
    await client.post(f"/api/v1/projects/{proj_id}/scripts/import", json={"raw_content": script, "auto_apply_proposal": True})
    shots = (await client.get(f"/api/v1/projects/{proj_id}/shots")).json()
    assert len(shots) == 2
    shot1, shot2 = shots[0], shots[1]

    # 2. Configure Shot 2 for frame chaining -> becomes blocked waiting for Shot 1
    patch_res = await client.patch(
        f"/api/v1/projects/{proj_id}/shots/{shot2['id']}",
        json={"continuity_mode": "frame_chain"},
    )
    assert patch_res.status_code == 200

    # Verify Shot 2 is blocked from dispatch before Shot 1 finishes
    launch = (await client.post(f"/api/v1/projects/{proj_id}/batch/launch", json={"connection_id": conn_id, "model_id": "muse-video-v1"})).json()
    assert launch["enqueued_count"] == 1
    assert shot2["id"] in launch["blocked_shot_ids"]

    # 3. Enqueue and step Shot 1 with real video
    task_outcomes["task_1"] = video_s1_t1
    async with maker() as db:
        # Step 1: dispatch Shot 1
        tasks_s1 = (await db.execute(select(generation_queue.GenerationTaskRecord).where(generation_queue.GenerationTaskRecord.shot_id == shot1["id"]))).scalars().all()
        assert len(tasks_s1) == 1
        t1 = tasks_s1[0]
        step1_res = await GenerationQueueService.step_task(db, t1.id)
        assert step1_res.state == QueueTaskState.RUNNING
        assert step1_res.external_task_id == "task_1"

        # Step 2: poll & download & extract boundary frames with FFmpeg
        step2_res = await GenerationQueueService.step_task(db, t1.id)
        assert step2_res.state == QueueTaskState.SUCCEEDED
        assert step2_res.take_id is not None

    # Verify DB & Asset state for Shot 1:
    async with maker() as db:
        take1_row = await db.get(ShotTakeRecord, step2_res.take_id)
        assert take1_row is not None
        assert take1_row.is_selected is True
        assert take1_row.first_frame_asset_id is not None
        assert take1_row.last_frame_asset_id is not None

        # Verify last frame asset
        lf_asset = await db.get(Asset, take1_row.last_frame_asset_id)
        assert lf_asset is not None
        assert lf_asset.asset_type == "reference"
        assert lf_asset.mime_type == "image/png"
        assert lf_asset.is_locked_reference is True

        # Verify real PNG file on disk
        lf_path = Path(media_root) / lf_asset.storage_rel_path
        assert lf_path.is_file()
        lf_bytes = lf_path.read_bytes()
        assert lf_bytes.startswith(b"\x89PNG\r\n\x1a\n")
        assert len(lf_bytes) == lf_asset.size_bytes
        assert hashlib.sha256(lf_bytes).hexdigest() == lf_asset.sha256

        # Verify Shot 1 state
        s1_row = await db.get(ShotRecord, shot1["id"])
        assert s1_row.generation_state == ShotGenerationState.SUCCEEDED
        assert s1_row.last_frame_asset_id == lf_asset.id

        # 4. Verify propagation to Shot 2:
        s2_row = await db.get(ShotRecord, shot2["id"])
        assert s2_row.first_frame_asset_id == lf_asset.id
        assert s2_row.generation_state == ShotGenerationState.NOT_STARTED

    # 5. Enqueue and dispatch Shot 2:
    task_outcomes["task_2"] = video_s2_t1
    enqueue_s2 = await client.post(
        "/api/v1/queue/tasks",
        json={
            "shot_id": shot2["id"],
            "connection_id": conn_id,
            "task_type": "video",
            "model_id": "muse-video-v1",
        },
    )
    assert enqueue_s2.status_code == 201
    task_s2_id = enqueue_s2.json()["id"]

    async with maker() as db:
        # Step dispatch for Shot 2
        s2_step1 = await GenerationQueueService.step_task(db, task_s2_id)
        assert s2_step1.state == QueueTaskState.RUNNING
        assert s2_step1.external_task_id == "task_2"

    # Verify provider payload sent for Shot 2 contains the EXACT extracted boundary PNG!
    assert len(dispatched_requests) == 2
    s2_payload = dispatched_requests[1]
    # Check that conditioning image field was sent as base64 data URI
    assert "image" in s2_payload or "first_frame_image" in s2_payload
    data_uri = s2_payload.get("image") or s2_payload.get("first_frame_image")
    assert isinstance(data_uri, str)
    assert data_uri.startswith("data:image/png;base64,")

    # Decode and assert the sent bytes match the exact real PNG extracted from Shot 1
    raw_b64 = data_uri.split(",", 1)[1]
    submitted_png_bytes = base64.b64decode(raw_b64)
    assert submitted_png_bytes == lf_bytes
    assert hashlib.sha256(submitted_png_bytes).hexdigest() == lf_asset.sha256

    # Complete Shot 2
    async with maker() as db:
        s2_step2 = await GenerationQueueService.step_task(db, task_s2_id)
        assert s2_step2.state == QueueTaskState.SUCCEEDED
        s2_take = await db.get(ShotTakeRecord, s2_step2.take_id)
        assert s2_take is not None
        assert s2_take.last_frame_asset_id is not None

    # 6. Re-pointing test: Shot 1 generates Take 2 with different video
    task_outcomes["task_3"] = video_s1_t2
    enqueue_s1_t2 = await client.post(
        f"/api/v1/projects/{proj_id}/shots/{shot1['id']}/takes/{take1_row.id}/flag-continuity",
        json={
            "continuity_flagged": True,
            "director_notes": "Retrying for alternate sunset frame",
            "regenerate_now": True,
            "connection_id": conn_id,
        },
    )
    assert enqueue_s1_t2.status_code == 200
    task_s1_t2_id = enqueue_s1_t2.json()["regenerated_task_id"]
    assert task_s1_t2_id is not None

    async with maker() as db:
        await GenerationQueueService.step_task(db, task_s1_t2_id)  # dispatch -> task_3
        s1_t2_done = await GenerationQueueService.step_task(db, task_s1_t2_id)  # complete
        assert s1_t2_done.state == QueueTaskState.SUCCEEDED
        take2_row = await db.get(ShotTakeRecord, s1_t2_done.take_id)
        assert take2_row.id != take1_row.id
        assert take2_row.last_frame_asset_id != take1_row.last_frame_asset_id

        # Before selecting Take 2, Shot 2 still points to Take 1's frame
        s2_before_reselect = await db.get(ShotRecord, shot2["id"])
        assert s2_before_reselect.first_frame_asset_id == take1_row.last_frame_asset_id

    # Select Take 2 for Shot 1
    sel_res = await client.post(f"/api/v1/queue/shots/{shot1['id']}/takes/{take2_row.id}/select")
    assert sel_res.status_code == 200
    assert shot2["id"] in sel_res.json()["propagated_downstream_shots"]

    # Verify Shot 2's conditioning frame was re-pointed to Take 2's real last frame
    async with maker() as db:
        s2_after_reselect = await db.get(ShotRecord, shot2["id"])
        assert s2_after_reselect.first_frame_asset_id == take2_row.last_frame_asset_id


@pytest.mark.asyncio
async def test_frame_chaining_refuses_corrupted_boundary_frame_asset(env, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    client, maker, media_root = env
    require_ffmpeg()

    p_res = await client.post("/api/v1/projects", json={"name": "Corruption Test"})
    proj_id = p_res.json()["id"]

    script = "SCENE 1: Test\nSHOT 1: First\n- Action: A\nSHOT 2: Second\n- Action: B\n"
    await client.post(f"/api/v1/projects/{proj_id}/scripts/import", json={"raw_content": script, "auto_apply_proposal": True})
    shots = (await client.get(f"/api/v1/projects/{proj_id}/shots")).json()
    shot1, shot2 = shots[0], shots[1]

    # Create a real asset for Shot 1's last frame
    png_path = media_root / "boundary_frames" / "test_frame.png"
    png_path.parent.mkdir(parents=True, exist_ok=True)
    real_png = (
        b"\x89PNG\r\n\x1a\n"
        + b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
        + b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0"
        + b"\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    png_path.write_bytes(real_png)

    async with maker() as db:
        asset = Asset(
            id="ast_frame_corrupt",
            project_id=proj_id,
            scene_id=shot1["scene_id"],
            shot_id=shot1["id"],
            asset_type="reference",
            filename="test_frame.png",
            storage_rel_path="boundary_frames/test_frame.png",
            mime_type="image/png",
            size_bytes=len(real_png),
            sha256=hashlib.sha256(real_png).hexdigest(),
            is_locked_reference=True,
        )
        db.add(asset)
        s2 = await db.get(ShotRecord, shot2["id"])
        s2.continuity_mode = "frame_chain"
        s2.first_frame_asset_id = asset.id
        await db.commit()

        # 1. Valid frame loads cleanly
        data_uri = await GenerationQueueService.load_first_frame_data_uri(db, s2)
        assert data_uri is not None
        assert data_uri.startswith("data:image/png;base64,")

        # 2. Tampered file (wrong SHA-256) fails closed with ProviderFailure
        png_path.write_bytes(real_png[:-1] + b"\x00")
        with pytest.raises(ProviderFailure, match="SHA-256"):
            await GenerationQueueService.load_first_frame_data_uri(db, s2)

        # 3. Truncated / empty file fails closed
        png_path.write_bytes(b"")
        with pytest.raises(ProviderFailure):
            await GenerationQueueService.load_first_frame_data_uri(db, s2)

        # 4. Deleted file fails closed
        png_path.unlink()
        with pytest.raises(ProviderFailure, match="missing or has an unsafe storage path"):
            await GenerationQueueService.load_first_frame_data_uri(db, s2)
