"""Reference image jobs (ADR-020): Story Bible references, shot first frames, conditioning."""
from __future__ import annotations

import asyncio
import json
import hashlib
import io
import itertools
import os
import tempfile

from PIL import Image
from types import SimpleNamespace
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_reference_test_"))

from muse_orchestrator.application import reference_image_service as ris  # noqa: E402
from muse_orchestrator.application.reference_image_service import ReferenceImageService  # noqa: E402
from muse_orchestrator.application.services import ApplicationError  # noqa: E402
from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.infrastructure.repositories import StudioRepository  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Asset,
    Base,
    ProviderConnection,
    ReferenceImageJob,
    ShotRecord,
    ShotTakeRecord,
    StoryBibleEntry,
)
from muse_orchestrator.providers.base import (  # noqa: E402
    ErrorCategory,
    ProviderFailure,
    ProviderTask,
    ProviderTaskStatus,
    StoredMedia,
)
from muse_orchestrator.services.generation_guards import request_snapshot_of, resolve_conditioning_frame  # noqa: E402
from muse_orchestrator.services.generation_queue import GenerationQueueService  # noqa: E402
from muse_orchestrator.services.prompt_compiler import MOTION_PROMPT_OPENING  # noqa: E402
from muse_orchestrator.services.reference_prompts import (  # noqa: E402
    STYLE_REFERENCE_NOTE,
    bible_reference_prompt,
    shot_first_frame_prompt,
    with_style_reference,
)
from muse_orchestrator.services.script_v2 import V2_EXAMPLE  # noqa: E402

# A complete 1x1 PNG.
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082"
)
SECRET = "sk-reference-secret-123456"


class _Pool:
    def __init__(self) -> None:
        self.jobs: list[tuple[str, tuple, dict]] = []

    async def enqueue_job(self, function: str, *args: Any, **kwargs: Any) -> object:
        self.jobs.append((function, args, kwargs))
        return object()


_RENDERS = itertools.count(1)


def _png(seed: int) -> bytes:
    """A distinct 1x1 PNG per seed."""
    buf = io.BytesIO()
    Image.new("RGB", (1, 1), (seed % 256, (seed // 256) % 256, 7)).save(buf, "PNG")
    return buf.getvalue()


class FakeImageProvider:
    """Scripted image provider: ``dispatches`` and ``polls`` are consumed in order."""

    def __init__(self, polls: list[Any], dispatches: list[Any] | None = None) -> None:
        self.polls = list(polls)
        self.dispatches = list(dispatches or [])
        self.requests: list[Any] = []
        self.cancelled: list[str] = []
        self.downloads: list[str] = []
        self.repeat: bytes | None = None

    async def generate_image(self, request: Any) -> ProviderTask:
        self.requests.append(request)
        outcome = self.dispatches.pop(0) if self.dispatches else None
        if isinstance(outcome, BaseException):
            raise outcome
        return ProviderTask(external_task_id=f"img:task_{len(self.requests)}", status="queued")

    async def get_task(self, task_id: str) -> ProviderTaskStatus:
        status = self.polls.pop(0)
        if isinstance(status, BaseException):
            raise status
        return ProviderTaskStatus(external_task_id=task_id, **status)

    async def cancel(self, task_id: str) -> None:
        self.cancelled.append(task_id)

    async def download_result(self, result_ref: str, dest_dir: str) -> StoredMedia:
        self.downloads.append(result_ref)
        os.makedirs(dest_dir, exist_ok=True)
        path = os.path.join(dest_dir, f"ref_{len(self.downloads)}_{os.urandom(4).hex()}.png")
        # Every render is a different image, unless the test makes the provider repeat one.
        data = self.repeat or _png(next(_RENDERS))
        with open(path, "wb") as stream:
            stream.write(data)
        return StoredMedia(local_path=path, mime_type="image/png", size_bytes=len(data),
                           sha256=hashlib.sha256(data).hexdigest())


DONE = {"status": "succeeded", "result_media_url": "http://127.0.0.1:9/v1/media/img.png"}


@pytest.fixture()
async def env(tmp_path):
    # A file, not ":memory:": an in-memory database gets SQLAlchemy's StaticPool, one connection
    # shared by every session. Then a request that only reads and rolls back discards the
    # worker's flushed but uncommitted write (the second task id), the operator's reply goes to
    # the first, cancelled task and the job times out. That happened on CI, where the API polls
    # land inside the worker's flush-to-commit window. A file gives each session its own
    # connection, as PostgreSQL and the development database do.
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'reference_images.sqlite3'}", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    pool = _Pool()
    app.state.arq_pool = pool
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, pool
    finally:
        app.dependency_overrides.clear()
        app.state.arq_pool = previous_pool
        await engine.dispose()


async def _setup(client: AsyncClient, provider_type: str = "muse2api") -> tuple[str, str]:
    pid = (await client.post("/api/v1/projects", json={"name": "n", "aspect_ratio": "16:9", "fps": 24})).json()["id"]
    imported = await client.post(
        f"/api/v1/projects/{pid}/scripts/import", json={"raw_content": V2_EXAMPLE, "auto_apply_proposal": True}
    )
    assert imported.status_code in (200, 201), imported.text
    response = await client.post("/api/v1/connections", json={
        "name": f"gw-{provider_type}", "provider_type": provider_type, "base_url": "http://127.0.0.1:9", "api_key": SECRET,
    })
    assert response.status_code == 201, response.text
    return pid, response.json()["id"]


async def _run(maker, job_id: str, provider: FakeImageProvider, sleeps: list[float] | None = None) -> str:
    async def sleep(seconds: float) -> None:
        (sleeps if sleeps is not None else []).append(seconds)

    async with maker() as session:
        service = ReferenceImageService(StudioRepository(session), provider_factory=lambda conn: provider, sleep=sleep)
        return await service.run_job(job_id)


async def _shots(client: AsyncClient, pid: str) -> list[dict]:
    return (await client.get(f"/api/v1/projects/{pid}/shots")).json()


async def _bible(client: AsyncClient, pid: str) -> dict[str, dict]:
    return {e["code_name"]: e for e in (await client.get(f"/api/v1/projects/{pid}/story-bible")).json()}


async def _bible_reference(client, maker, pid: str, cid: str, code: str) -> str:
    job = (await client.post(f"/api/v1/projects/{pid}/story-bible/{code}/reference-images",
                             json={"connection_id": cid})).json()
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    return (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job['id']}")).json()["result_asset_id"]


# --- Story Bible references ----------------------------------------------------------------


async def test_bible_reference_job_appends_a_locked_image_to_the_entry(env) -> None:
    client, maker, pool = env
    pid, cid = await _setup(client)
    response = await client.post(
        f"/api/v1/projects/{pid}/story-bible/char_conan_edogawa/reference-images", json={"connection_id": cid}
    )
    assert response.status_code == 202, response.text
    job = response.json()
    assert (job["state"], job["target_kind"], job["model_id"], job["aspect_ratio"]) == (
        "queued", "bible_entry", "muse-image", "16:9")
    assert "Character reference sheet of Conan Edogawa" in job["prompt"]
    assert pool.jobs == [("reference_image_job", (job["id"],), {"_job_id": f"reference-image:{job['id']}"})]

    provider = FakeImageProvider([{"status": "running"}, DONE])
    sleeps: list[float] = []
    assert await _run(maker, job["id"], provider, sleeps) == "succeeded"
    assert sleeps == [ris.POLL_INTERVAL_SECONDS, ris.POLL_INTERVAL_SECONDS]
    request = provider.requests[0]
    assert (request.model_id, request.aspect_ratio, request.reference_image_urls, request.idempotency_key) == (
        "muse-image", "16:9", [], job["id"])

    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job['id']}")).json()
    assert done["state"] == "succeeded" and done["external_task_id"] == "img:task_1"
    entry = (await _bible(client, pid))["char_conan_edogawa"]
    assert entry["reference_asset_ids"] == [done["result_asset_id"]]
    async with maker() as session:
        asset = await session.get(Asset, done["result_asset_id"])
        assert (asset.asset_type, asset.is_locked_reference, asset.shot_id, asset.mime_type) == (
            "reference", True, None, "image/png")
        assert os.path.isfile(os.path.join(settings.media_root, asset.storage_rel_path))


async def test_bible_reference_refuses_style_entries_mock_connections_and_foreign_assets(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    base = f"/api/v1/projects/{pid}/story-bible"
    style = await client.post(f"{base}/style_global/reference-images", json={"connection_id": cid})
    assert style.status_code == 422 and "reference_target_unsupported" in style.text
    missing = await client.post(f"{base}/char_nobody/reference-images", json={"connection_id": cid})
    assert missing.status_code == 404
    foreign = await client.post(f"{base}/char_conan_edogawa/reference-images",
                                json={"connection_id": cid, "reference_asset_ids": ["ast_other"]})
    assert foreign.status_code == 422
    _pid2, mock_cid = await _setup(client, provider_type="mock")
    mock = await client.post(f"{base}/char_conan_edogawa/reference-images", json={"connection_id": mock_cid})
    assert mock.status_code == 422 and "reference_connection_unsupported" in mock.text
    async with maker() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.code_name == "char_conan_edogawa", StoryBibleEntry.project_id == pid))).scalar_one()
        entry.reference_asset_ids = [f"ast_{i}" for i in range(ris.MAX_ENTRY_REFERENCE_ASSETS)]
        await session.commit()
    full = await client.post(f"{base}/char_conan_edogawa/reference-images", json={"connection_id": cid})
    assert full.status_code == 422 and "too_many_reference_images" in full.text
    unknown = await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/rij_missing")
    assert unknown.status_code == 404


# --- Shot first frames ---------------------------------------------------------------------


async def test_shot_first_frame_uses_bible_references_and_never_creates_a_take(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    conan = await _bible_reference(client, maker, pid, cid, "char_conan_edogawa")
    room = await _bible_reference(client, maker, pid, cid, "loc_living_room")
    shot = next(s for s in await _shots(client, pid) if "char_conan_edogawa" in s["subject_codes"])

    response = await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                                 json={"connection_id": cid})
    assert response.status_code == 202, response.text
    job = response.json()
    assert job["target_kind"] == "shot_first_frame" and job["target_id"] == shot["id"]
    # The stairs shot is action_wide (Yuka runs): the acting character (no image yet), the set, then
    # the rest of the cast by importance (spec 6.4); every choice is recorded with its reason.
    assert job["reference_asset_ids"] == [room, conan]
    assert job["prompt"].startswith("Opening frame of a film shot")
    async with maker() as session:
        record = (await session.get(ReferenceImageJob, job["id"])).reference_selection
    assert [(s["slot_class"], s["reason"]) for s in record["slots"]] == [
        ("location", "location sheet (no scene master)"), ("character", "cast by importance: legacy")]
    assert record["coverage"]["char_conan_edogawa"]["reference"] == "full_reference"
    assert record["coverage"]["char_yuka_kobayashi"] == {"reference": "text_only", "reason": "no_reference", "planned": "in_frame"}

    provider = FakeImageProvider([DONE])
    assert await _run(maker, job["id"], provider) == "succeeded"
    assert len(provider.requests[0].reference_image_urls) == 2
    assert all(u.startswith("data:image/png;base64,") for u in provider.requests[0].reference_image_urls)

    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job['id']}")).json()
    updated = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert updated["first_frame_asset_id"] == done["result_asset_id"]
    assert updated["selected_take_id"] is None
    async with maker() as session:
        takes = (await session.execute(select(func.count()).select_from(ShotTakeRecord))).scalar_one()
        assert takes == 0
        asset = await session.get(Asset, done["result_asset_id"])
        assert (asset.shot_id, asset.is_locked_reference) == (shot["id"], False)
        # ADR-020: a standard shot is now conditioned on its operator-set first frame.
        record = await session.get(ShotRecord, shot["id"])
        assert record.continuity_mode == "standard"
        frame = await resolve_conditioning_frame(session, record)
        assert (frame.asset_id, frame.source, frame.missing) == (done["result_asset_id"], "operator", False)


class ThreeByTwoProvider(FakeImageProvider):
    """Returns a 3:2 still, like muse.ai does for a 16:9 request."""

    async def download_result(self, result_ref: str, dest_dir: str) -> StoredMedia:
        from io import BytesIO

        from PIL import Image

        buffer = BytesIO()
        Image.new("RGB", (300, 200), (200, 10, 10)).save(buffer, format="PNG")
        data = buffer.getvalue()
        self.downloads.append(result_ref)
        os.makedirs(dest_dir, exist_ok=True)
        path = os.path.join(dest_dir, f"wide_{os.urandom(4).hex()}.png")
        with open(path, "wb") as stream:
            stream.write(data)
        return StoredMedia(local_path=path, mime_type="image/png", size_bytes=len(data),
                           sha256=hashlib.sha256(data).hexdigest())


async def test_first_frames_are_cropped_to_the_project_aspect_ratio(env) -> None:
    from PIL import Image

    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = (await _shots(client, pid))[0]
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                             json={"connection_id": cid})).json()
    assert await _run(maker, job["id"], ThreeByTwoProvider([DONE])) == "succeeded"
    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job['id']}")).json()
    async with maker() as session:
        asset = await session.get(Asset, done["result_asset_id"])
        path = os.path.join(settings.media_root, asset.storage_rel_path)
        with Image.open(path) as image:
            assert image.size == (300, 169)
        assert asset.size_bytes == os.path.getsize(path)
        with open(path, "rb") as stream:
            assert asset.sha256 == hashlib.sha256(stream.read()).hexdigest()
        # Only the cropped file is kept.
        assert os.listdir(os.path.dirname(path)) == [os.path.basename(path)]


async def test_style_image_goes_first_in_every_image_request(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    conan = await _bible_reference(client, maker, pid, cid, "char_conan_edogawa")
    room = await _bible_reference(client, maker, pid, cid, "loc_living_room")
    async with maker() as session:
        style = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.code_name == "style_global", StoryBibleEntry.project_id == pid))).scalar_one()
        # Stands in for an uploaded screenshot of the target series.
        style.reference_asset_ids = [room]
        await session.commit()

    shot = next(s for s in await _shots(client, pid) if "char_conan_edogawa" in s["subject_codes"])
    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert frame["reference_asset_ids"] == [room, conan]
    assert frame["prompt"].startswith(STYLE_REFERENCE_NOTE + "\nOpening frame of a film shot")

    sheet = (await client.post(f"/api/v1/projects/{pid}/story-bible/char_conan_edogawa/reference-images",
                               json={"connection_id": cid, "reference_asset_ids": [conan]})).json()
    assert sheet["reference_asset_ids"] == [room, conan]
    assert sheet["prompt"].startswith(STYLE_REFERENCE_NOTE + "\nCharacter reference sheet of Conan Edogawa")

    custom = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                                json={"connection_id": cid, "prompt": "Conan alone by the window"})).json()
    # An operator-written prompt is sent with the same images, so it gets the same role notes.
    assert custom["prompt"] == (
        f"{STYLE_REFERENCE_NOTE}\nConan alone by the window\n"
        "Image 2 is the identity reference of Conan Edogawa: keep the face, hair, skin tone and outfit; do not "
        "copy its pose, framing, background or lighting. If it is a sheet of several views, draw Conan Edogawa "
        "only once."
    )


async def test_a_video_from_a_first_frame_gets_the_motion_prompt(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    frame = await _bible_reference(client, maker, pid, cid, "char_conan_edogawa")
    shots = await _shots(client, pid)
    framed, plain = shots[0], next(s for s in shots[1:] if s.get("continuity_mode") != "frame_chain")
    async with maker() as session:
        conn = await session.get(ProviderConnection, cid)
        record = await session.get(ShotRecord, framed["id"])
        record.first_frame_asset_id = frame
        await session.commit()
        motion = record.motion_prompt
        # The frame already shows who and where: only motion, camera, audio and avoid terms are sent.
        assert motion.startswith(MOTION_PROMPT_OPENING)
        assert "Subjects:" not in motion and "Environment:" not in motion and "Style:" not in motion
        assert "Avoid: " in motion and record.negative_prompt.split(",")[0] in motion
        task, created = await GenerationQueueService.enqueue_shot_generation(session, record, conn, model_id="muse-video")
        assert created and task.prompt_snapshot == motion
        assert request_snapshot_of(task)["prompt_mode"] == "motion"

        other = await session.get(ShotRecord, plain["id"])
        other.first_frame_asset_id = None
        await session.commit()
        full, _ = await GenerationQueueService.enqueue_shot_generation(session, other, conn, model_id="muse-video")
        assert full.prompt_snapshot == other.prompt_final
        assert request_snapshot_of(full)["prompt_mode"] == "full"


async def test_shot_emotion_and_lighting_reach_every_prompt(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = (await _shots(client, pid))[0]
    before = shot["prompt_final"] if "prompt_final" in shot else None
    patched = await client.patch(
        f"/api/v1/projects/{pid}/shots/{shot['id']}",
        json={"emotion": "Conan: sharp, narrowed eyes", "lighting": "a white lightning flash fills the room"},
    )
    assert patched.status_code == 200, patched.text
    assert "Emotion: Conan: sharp, narrowed eyes." in patched.json()["prompt_final"]
    listed = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert (listed["emotion"], listed["lighting"]) == (
        "Conan: sharp, narrowed eyes", "a white lightning flash fills the room")
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        assert "Emotion: Conan: sharp, narrowed eyes." in record.prompt_final
        assert "Lighting: a white lightning flash fills the room." in record.prompt_final
        # The motion prompt carries the performance; the lighting is already in the first frame.
        assert "Emotion: Conan: sharp, narrowed eyes." in record.motion_prompt
        assert "lightning flash" not in record.motion_prompt
        assert before is None or before != record.prompt_final
    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert "Emotion and expression: Conan: sharp, narrowed eyes." in frame["prompt"]
    # The shot's lighting is the one "Lighting:" line; the location's own light, if any, is kept beside it.
    assert frame["prompt"].count("Lighting:") == 1
    assert "Lighting: a white lightning flash fills the room." in frame["prompt"]


async def test_continuity_state_carries_to_later_shots_of_the_scene(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    first = shots[0]
    later = next(s for s in shots[1:] if s["scene_id"] == first["scene_id"])
    other_scene = next((s for s in shots if s["scene_id"] != first["scene_id"]), None)
    patched = await client.patch(
        f"/api/v1/projects/{pid}/shots/{first['id']}",
        json={"continuity_state": "Library door: broken open"},
    )
    assert patched.status_code == 200, patched.text
    async with maker() as session:
        later_row = await session.get(ShotRecord, later["id"])
        assert "State that must hold: Library door: broken open." in later_row.prompt_final
        if other_scene is not None:
            # Facts never cross into another scene.
            other_row = await session.get(ShotRecord, other_scene["id"])
            assert "broken open" not in other_row.prompt_final
    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{later['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert "State that must hold: Library door: broken open." in frame["prompt"]


async def test_screen_direction_reaches_every_prompt_and_a_flip_is_linted(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    yuka = next(s for s in shots if "char_yuka_kobayashi" in s["subject_codes"])
    assert yuka["screen_direction"].startswith("YUKA_KOBAYASHI: screen-left")
    async with maker() as session:
        row = await session.get(ShotRecord, yuka["id"])
        expected = "Screen direction (hold it across cuts): YUKA_KOBAYASHI: screen-left"
        assert expected in row.prompt_final and expected in row.motion_prompt
        assert "never mirror or flip the picture" in row.motion_prompt
        assert not any(i["code"] == "SCREEN_DIRECTION_FLIP" for i in row.lint_report_json)
    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{yuka['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert expected in frame["prompt"]
    # The shot before puts Yuka on the other side; she does not walk there, so the cut flips her.
    before = next(s for s in shots if s["scene_id"] == yuka["scene_id"]
                  and s["sequence_index"] < yuka["sequence_index"])
    patched = await client.patch(f"/api/v1/projects/{pid}/shots/{before['id']}",
                                 json={"screen_direction": "YUKA_KOBAYASHI: screen-right, looks screen-left"})
    assert patched.status_code == 200, patched.text
    async with maker() as session:
        lint = (await session.get(ShotRecord, yuka["id"])).lint_report_json
    flips = [i for i in lint if i["code"] == "SCREEN_DIRECTION_FLIP"]
    assert len(flips) == 1 and "screen-right → screen-left" in flips[0]["message"]


async def test_chained_shot_takes_its_first_frame_from_the_previous_shot(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    first, second = (await _shots(client, pid))[:2]
    async with maker() as session:
        record = await session.get(ShotRecord, second["id"])
        record.continuity_mode, record.previous_shot_id = "frame_chain", first["id"]
        await session.commit()
    response = await client.post(f"/api/v1/projects/{pid}/shots/{second['id']}/first-frame-image",
                                 json={"connection_id": cid})
    assert response.status_code == 422 and "first_frame_from_upstream" in response.text


async def test_standard_shot_with_a_deleted_operator_frame_fails_closed(env) -> None:
    client, maker, _pool = env
    pid, _cid = await _setup(client)
    shot = (await _shots(client, pid))[0]
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        record.first_frame_asset_id = "ast_gone"
        await session.commit()
        frame = await resolve_conditioning_frame(session, record)
        assert (frame.asset_id, frame.source, frame.missing) == (None, "operator", True)
        record.first_frame_asset_id = None
        frame = await resolve_conditioning_frame(session, record)
        assert (frame.asset_id, frame.missing) == (None, False)


# --- failures and retries --------------------------------------------------------------------


async def _bible_job(client, pid: str, cid: str) -> str:
    return (await client.post(f"/api/v1/projects/{pid}/story-bible/char_ran_mori/reference-images",
                              json={"connection_id": cid})).json()["id"]


async def test_busy_dispatch_and_no_account_upstream_are_retried(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    busy = ProviderFailure(ErrorCategory.RATE_LIMITED, "account busy", retryable=True)
    provider = FakeImageProvider(
        [{"status": "failed", "error_code": "no_account_available", "error_message": "no account"}, DONE],
        dispatches=[busy, None, None],
    )
    sleeps: list[float] = []
    assert await _run(maker, job_id, provider, sleeps) == "succeeded"
    assert len(provider.requests) == 3
    assert sleeps[0] == ris.BUSY_RETRY_DELAYS_SECONDS[0]


async def test_unknown_dispatch_outcome_is_never_resent(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    unknown = ProviderFailure(ErrorCategory.DISPATCH_OUTCOME_UNKNOWN, f"timeout {SECRET}", retryable=False)
    provider = FakeImageProvider([], dispatches=[unknown])
    assert await _run(maker, job_id, provider) == "failed"
    assert len(provider.requests) == 1
    job = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert "dispatch_outcome_unknown" in job["error_message"] and SECRET not in job["error_message"]
    assert (await _bible(client, pid))["char_ran_mori"]["reference_asset_ids"] == []


class AskingProvider(FakeImageProvider):
    """Every task asks ``question`` until it is answered (``reply``) or cancelled."""

    def __init__(self, question: dict[str, Any]) -> None:
        super().__init__([])
        self.question = question
        self.replies: list[tuple[str, dict[str, str]]] = []

    async def get_task(self, task_id: str) -> ProviderTaskStatus:
        if task_id in self.cancelled:
            return ProviderTaskStatus(external_task_id=task_id, status="failed", error_code="cancelled")
        if any(answered == task_id for answered, _ in self.replies):
            return ProviderTaskStatus(external_task_id=task_id, **DONE)
        return ProviderTaskStatus(external_task_id=task_id, status="needs_input", question=self.question)

    async def reply(self, task_id: str, answer: dict[str, str]) -> ProviderTaskStatus:
        self.replies.append((task_id, answer))
        return ProviderTaskStatus(external_task_id=task_id, status="running")


QUESTION = {"kind": "question", "text": "Try the wider hallway shot?", "options": ["Yes, the wider one"], "asked_at": None}


async def _start_waiting_job(env, provider: AskingProvider):
    """Run a job in the background until it waits for the operator; return (pid, job_id, worker)."""
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)

    async def sleep(_seconds: float) -> None:
        await asyncio.sleep(0.002)

    async def work() -> str:
        async with maker() as session:
            service = ReferenceImageService(StudioRepository(session), provider_factory=lambda c: provider, sleep=sleep)
            return await service.run_job(job_id)

    worker = asyncio.create_task(work())
    for _ in range(500):
        job = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
        if job["state"] == "awaiting_input":
            return pid, job_id, worker, job
        await asyncio.sleep(0.002)
    worker.cancel()
    raise AssertionError("the job never waited for an answer")


async def _operator(maker, provider):
    session = maker()
    return session, ReferenceImageService(StudioRepository(session), provider_factory=lambda c: provider)


async def test_a_second_question_waits_and_the_answer_goes_to_the_same_conversation(env) -> None:
    client, maker, _pool = env
    provider = AskingProvider(QUESTION)
    pid, job_id, worker, waiting = await _start_waiting_job(env, provider)
    # The first question is dropped once for a fresh conversation; the second one waits.
    assert provider.cancelled == ["img:task_1"] and len(provider.requests) == 2
    assert waiting["question"] == {"kind": "question", "text": QUESTION["text"], "options": QUESTION["options"]}
    assert waiting["stale"] is False

    session, service = await _operator(maker, provider)
    async with session:
        with pytest.raises(ApplicationError) as invalid:
            await service.reply_job(pid, job_id, choice="Something else")
        assert invalid.value.status_code == 422
        replied = await service.reply_job(pid, job_id, choice="Yes, the wider one")
        assert replied.state == "running" and replied.question_json is None

    assert await asyncio.wait_for(worker, 5) == "succeeded"
    # Answered in the waiting task itself: no new conversation, nothing cancelled.
    assert provider.replies == [("img:task_2", {"choice": "Yes, the wider one"})]
    assert len(provider.requests) == 2 and provider.cancelled == ["img:task_1"]
    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert done["state"] == "succeeded" and done["question"] is None and done["result_asset_id"]


async def test_a_waiting_job_can_be_skipped_and_only_waiting_jobs_take_answers(env) -> None:
    client, maker, _pool = env
    provider = AskingProvider(QUESTION)
    pid, job_id, worker, _waiting = await _start_waiting_job(env, provider)

    response = await client.post(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}/reply", json={})
    assert response.status_code == 422  # exactly one of text/choice
    session, service = await _operator(maker, provider)
    async with session:
        await service.cancel_waiting_job(pid, job_id)
    assert await asyncio.wait_for(worker, 5) == "failed"
    assert provider.cancelled == ["img:task_1", "img:task_2"] and provider.replies == []
    job = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert "Skipped by the operator" in job["error_message"]
    # The question stays on the failed job so a new job can follow it.
    assert job["question"]["text"] == QUESTION["text"]

    late = await client.post(
        f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}/reply", json={"text": "wider please"}
    )
    assert late.status_code == 409
    assert (await client.post(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}/cancel")).status_code == 409


async def test_an_unanswered_question_times_out(env, monkeypatch) -> None:
    client, maker, _pool = env
    monkeypatch.setattr(ris, "INPUT_WAIT_SECONDS", 10)
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    asked = {"status": "needs_input", "question": QUESTION}
    provider = FakeImageProvider([asked] * 5)
    assert await _run(maker, job_id, provider) == "failed"
    assert provider.cancelled == ["img:task_1", "img:task_2"]
    job = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert "No answer within" in job["error_message"]
    assert job["question"]["options"] == QUESTION["options"]


async def test_a_declined_frame_renders_on_the_retry(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    question = {"kind": "question", "text": "I couldn't generate that frame.", "options": [], "asked_at": None}
    provider = FakeImageProvider([{"status": "needs_input", "question": question}, DONE])
    assert await _run(maker, job_id, provider) == "succeeded"
    assert provider.cancelled == ["img:task_1"] and len(provider.requests) == 2
    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert done["question"] is None


async def test_deleted_target_fails_and_removes_the_downloaded_file(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    async with maker() as session:
        entry = (await session.execute(
            select(StoryBibleEntry).where(StoryBibleEntry.code_name == "char_ran_mori",
                                          StoryBibleEntry.project_id == pid))).scalar_one()
        await session.delete(entry)
        await session.commit()
    provider = FakeImageProvider([DONE])
    generated = os.path.join(settings.media_root, pid, "generated")
    before = set(os.listdir(generated)) if os.path.isdir(generated) else set()
    assert await _run(maker, job_id, provider) == "failed"
    assert set(os.listdir(generated)) == before
    async with maker() as session:
        assert (await session.execute(select(func.count()).select_from(Asset))).scalar_one() == 0


# --- prompt rules ------------------------------------------------------------------------------


def _entry(code: str, kind: str, refs: list[str], **attrs: Any) -> SimpleNamespace:
    return SimpleNamespace(code_name=code, entry_type=kind, display_name=code.title(), immutable_traits=f"{code} look",
                           mutable_attributes=attrs, reference_asset_ids=refs)


def test_prompts_carry_the_locked_look_outfit_and_style() -> None:
    style = _entry("style_global", "style", [], color_palette="navy", negative_constraints=["3D CGI"])
    char = _entry("hero", "character", [], current_outfit="red bow tie")
    assert "Outfit: red bow tie." in bible_reference_prompt(char, style)
    assert "Avoid: 3D CGI" in bible_reference_prompt(char, style)
    shot = SimpleNamespace(first_frame_prompt="", action_start="hero waits by the door", action="",
                           shot_size="medium_close_up", camera_angle="low", composition="hero left third",
                           subject_codes=["hero"], outfit_overrides={"hero": "wet coat"}, location_code="",
                           prop_codes=[])
    prompt = shot_first_frame_prompt(shot, {"hero": char}, style)
    assert "hero waits by the door" in prompt and "Framing: medium close-up: head and chest fill the frame, the background partly visible, low angle" in prompt
    assert "hero look; wearing wet coat." in prompt
    # Image requests carry no negative field, so the style's negatives are written into the prompt.
    assert prompt.endswith("Avoid: 3D CGI, text, captions, watermark.")


def test_style_reference_is_first_noted_and_never_cut() -> None:
    assert with_style_reference("p", ["a"], None) == ("p", ["a"])
    no_image = _entry("style_global", "style", [])
    assert with_style_reference("p", ["a"], no_image) == ("p", ["a"])
    style = _entry("style_global", "style", ["s"])
    text, refs = with_style_reference("p", ["a", "s", "b", "c", "d"], style)
    # Over the cap the caller refuses the request (spec 6.4); nothing is cut here.
    assert (text, refs) == (f"{STYLE_REFERENCE_NOTE}\np", ["s", "a", "b", "c", "d"])


# --- batch of first frames ---------------------------------------------------------------------


async def test_first_frame_batch_skips_chained_shots_runs_in_order_then_skips_existing(env) -> None:
    client, maker, pool = env
    pid, cid = await _setup(client)
    first, second = await _shots(client, pid)
    async with maker() as session:
        chained = await session.get(ShotRecord, second["id"])
        chained.continuity_mode, chained.previous_shot_id = "frame_chain", first["id"]
        await session.commit()

    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid, "skip_logic_review": True})
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["skipped"] == [{"shot_id": second["id"], "reason": "chained"}]
    job_ids = [job["id"] for job in body["jobs"]]
    assert [job["target_id"] for job in body["jobs"]] == [first["id"]]
    assert body["batch_id"].startswith("rib_") and body["jobs"][0]["batch_id"] == body["batch_id"]
    assert pool.jobs == [("reference_image_batch_job", (job_ids,), {"_job_id": f"reference-image-batch:{job_ids[0]}"})]

    provider = FakeImageProvider([DONE])
    async with maker() as session:
        service = ReferenceImageService(StudioRepository(session), provider_factory=lambda conn: provider,
                                        sleep=_no_sleep)
        assert await service.run_batch(job_ids) == {job_ids[0]: "succeeded"}
    listed = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs",
                               params={"target_kind": "shot_first_frame"})).json()["items"]
    assert [(j["id"], j["state"]) for j in listed] == [(job_ids[0], "succeeded")]
    assert next(s for s in await _shots(client, pid) if s["id"] == first["id"])["first_frame_asset_id"]

    again = (await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid, "skip_logic_review": True})).json()
    assert again["jobs"] == []
    assert {i["shot_id"]: i["reason"] for i in again["skipped"]} == {
        first["id"]: "has_first_frame", second["id"]: "chained"}
    redo = (await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": cid, "skip_logic_review": True, "only_missing": False})).json()
    assert [job["target_id"] for job in redo["jobs"]] == [first["id"]]


async def test_first_frame_batch_with_everything_skipped_schedules_nothing(env) -> None:
    client, _maker, pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                                 json={"connection_id": cid, "skip_logic_review": True, "shot_ids": [shots[0]["id"]]})
    assert len(response.json()["jobs"]) == 1
    pool.jobs.clear()
    again = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": cid, "skip_logic_review": True, "shot_ids": [shots[0]["id"]]})
    assert again.json() == {
        "batch_id": None, "jobs": [], "skipped": [{"shot_id": shots[0]["id"], "reason": "job_running"}]}
    assert pool.jobs == []
    foreign = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                                json={"connection_id": cid, "skip_logic_review": True, "shot_ids": ["sht_other"]})
    assert foreign.status_code == 422


async def test_first_frame_batch_is_capped(env, monkeypatch) -> None:
    client, _maker, _pool = env
    pid, cid = await _setup(client)
    monkeypatch.setattr(ris, "MAX_BATCH_JOBS", 1)
    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid, "skip_logic_review": True})
    assert response.status_code == 422 and "batch_too_large" in response.text


async def _no_sleep(seconds: float) -> None:
    return None


def test_queued_jobs_waiting_behind_a_live_batch_are_not_stale() -> None:
    from datetime import datetime, timedelta, timezone

    now = datetime(2026, 10, 27, 12, 0, tzinfo=timezone.utc)
    old, fresh = now - timedelta(minutes=30), now - timedelta(seconds=20)

    def job(job_id: str, state: str, updated: datetime, finished: datetime | None = None) -> Any:
        return SimpleNamespace(id=job_id, state=state, updated_at=updated, finished_at=finished)

    waiting = job("q", "queued", old)
    # A live running job keeps the waiting ones alive.
    assert ris.stale_job_ids([waiting, job("r", "running", fresh)], now) == set()
    # Between two images: one just finished, the next is not running yet.
    assert ris.stale_job_ids([waiting, job("d", "succeeded", old, finished=fresh)], now) == set()
    # A silent running job and the queue behind it are stale (the worker is gone).
    assert ris.stale_job_ids([waiting, job("r", "running", old)], now) == {"q", "r"}
    # A fresh queued job is never stale.
    assert ris.stale_job_ids([job("n", "queued", fresh)], now) == set()


async def test_a_dropped_first_question_stays_visible_until_the_image_arrives(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job_id = await _bible_job(client, pid, cid)
    seen: list = []
    provider = FakeImageProvider([{"status": "needs_input", "question": QUESTION}, {"status": "running"}, DONE])
    original_get = provider.get_task

    async def get_task(task_id):
        status = await original_get(task_id)
        async with maker() as session:
            from muse_orchestrator.models.domain import ReferenceImageJob
            row = await session.get(ReferenceImageJob, job_id)
            seen.append((row.state, bool(row.question_json)))
        return status

    provider.get_task = get_task
    assert await _run(maker, job_id, provider) == "succeeded"
    # While the second request renders, the job is running and still shows the first question.
    assert ("running", True) in seen
    done = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()
    assert done["question"] is None and done["state"] == "succeeded"


# --- first-frame QC ------------------------------------------------------------------------------


class FakeChat:
    """Vision chat stand-in: records the messages and answers with the scripted replies."""

    def __init__(self, replies: list[str]) -> None:
        self.replies = list(replies)
        self.calls: list[list[dict[str, Any]]] = []

    async def chat_completion(self, messages, model, *, timeout=None):  # noqa: ANN001
        self.calls.append(messages)
        return self.replies.pop(0)


async def _shot_with_frame(client, maker, pid: str, cid: str) -> dict:
    conan_ref = await _bible_reference(client, maker, pid, cid, "char_conan_edogawa")
    assert conan_ref
    shot = next(s for s in await _shots(client, pid) if s["subject_codes"] == ["char_conan_edogawa"]
                or "char_conan_edogawa" in s["subject_codes"])
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                             json={"connection_id": cid})).json()
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    return next(s for s in await _shots(client, pid) if s["id"] == shot["id"])


async def test_first_frame_qc_checks_the_frame_and_keeps_only_a_verified_pass(env) -> None:
    from muse_orchestrator.application.frame_qc_service import FrameQcService

    client, maker, pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    codes = shot["subject_codes"]

    response = await client.post(f"/api/v1/projects/{pid}/first-frame-qc",
                                 json={"connection_id": cid, "shot_ids": [shot["id"], "sht_missing"]})
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["queued"] == [shot["id"]]
    assert {"shot_id": "sht_missing", "reason": "not_found"} in body["skipped"]
    assert pool.jobs[-1][0] == "frame_qc_batch_job" and pool.jobs[-1][1] == (pid, [shot["id"]])
    queued = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert (queued["first_frame_qc"]["state"], queued["first_frame_qc"]["current"]) == ("queued", True)

    # The model says pass but reports the first cast member missing: the verdict is review.
    reply = json.dumps({"verdict": "pass", "framing_ok": True, "continuity_ok": True, "issues": [],
                        "characters": [{"code": codes[0], "present": False, "matches_reference": False,
                                        "screen_side": "absent"}]})
    chat = FakeChat([reply])
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: chat)
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}
    content = chat.calls[0][0]["content"]
    assert content[0]["type"] == "text" and "Image 1 is the shot frame." in content[0]["text"]
    # The frame first, then one reference per cast member that has one.
    assert [part["type"] for part in content[1:]] == ["image_url", "image_url"]
    assert all(part["image_url"]["url"].startswith("data:image/png;base64,") for part in content[1:])

    checked = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert (checked["state"], checked["verdict"], checked["current"]) == ("done", "review", True)
    assert f"Không thấy {codes[0]} trong khung." in checked["issues"]

    # Already checked: skipped; a new first frame makes the check stale.
    again = (await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid})).json()
    assert {"shot_id": shot["id"], "reason": "already_checked"} in again["skipped"]
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        record.first_frame_asset_id = "ast_other"
        await session.commit()
    stale = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert stale["current"] is False


async def test_first_frame_qc_asks_once_more_when_the_reply_has_no_json(env) -> None:
    from muse_orchestrator.application.frame_qc_service import QC_JSON_ONLY_RETRY, FrameQcService

    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid, "shot_ids": [shot["id"]]})
    good = json.dumps({"verdict": "pass", "framing_ok": True, "continuity_ok": True, "issues": [],
                       # The example's Hướng: Yuka screen-left, the others screen-right.
                       "characters": [{"code": c, "present": True, "matches_reference": True,
                                       "screen_side": "left" if "yuka" in c else "right"}
                                      for c in shot["subject_codes"]],
                       # Every checklist item holds (the checklist has at most 24 items).
                       "checks": [{"n": n, "ok": True, "seen": "as described"} for n in range(1, 25)]})
    chat = FakeChat(["Looks consistent to me.", good])
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: chat)
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}
    retry = chat.calls[1]
    assert [m["role"] for m in retry] == ["user", "assistant", "user"] and retry[2]["content"] == QC_JSON_ONLY_RETRY
    checked = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert checked["verdict"] == "pass"


def test_qc_verdict_rules() -> None:
    from muse_orchestrator.services.frame_qc import parse_verdict

    good = {"verdict": "pass", "framing_ok": True, "continuity_ok": True, "issues": [],
            "characters": [{"code": "char_a", "present": True, "matches_reference": True, "screen_side": "left"}]}
    assert parse_verdict("Sure! " + json.dumps(good), ["char_a"])["verdict"] == "pass"
    assert parse_verdict(json.dumps({**good, "framing_ok": False}), ["char_a"])["verdict"] == "review"
    # A cast member the model did not report counts as missing.
    missing = parse_verdict(json.dumps(good), ["char_a", "char_b"])
    assert missing["verdict"] == "review" and "Không thấy char_b trong khung." in missing["issues"]
    with pytest.raises(ValueError):
        parse_verdict("I cannot see the images.", ["char_a"])
    # A mirrored character fails even when the model calls the frame fine.
    flipped = parse_verdict(json.dumps({**good, "characters": [{**good["characters"][0], "facing": "left"}]}),
                            ["char_a"], {"char_a": ("right", "left")})
    assert flipped["verdict"] == "review" and flipped["direction_ok"] is False
    assert flipped["issues"] == ["char_a đứng bên trái màn hình; hướng màn hình cần bên phải màn hình."]
    turned = parse_verdict(json.dumps({**good, "characters": [{**good["characters"][0], "facing": "right"}]}),
                           ["char_a"], {"char_a": ("left", "left")})
    assert turned["issues"] == ["char_a nhìn sang phải; hướng màn hình cần nhìn sang trái."]
    assert parse_verdict(json.dumps(good), ["char_a"], {"char_a": ("left", "left")})["verdict"] == "pass"


def test_qc_checklist_decides_the_framing_item_by_item() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.frame_qc import parse_verdict, qc_checklist, qc_prompt

    shot = SimpleNamespace(
        composition="Daiki slumped over the desk slightly left of center, the statuette lying on the floor (by the desk, tipped over), fireplace screen-right",
        action_start="Daiki slumped under the green lamp", shot_size="extreme_close_up", camera_angle="high",
        subject_codes=[], outfit_overrides={}, emotion="",
    )
    location = SimpleNamespace(display_name="Library", immutable_traits="oak desk under the window; fireplace on the EAST wall")
    checklist = qc_checklist(shot, "Library door: broken open", location)
    assert [c["group"] for c in checklist] == ["framing"] * 3 + ["opening", "continuity", "set", "set"]
    # Commas inside parentheses stay in their clause.
    assert checklist[1]["item"] == "the statuette lying on the floor (by the desk, tipped over)"
    prompt = qc_prompt(shot, [], "Library door: broken open", "", ("loc", location, None))
    assert "2. [framing] the statuette lying on the floor (by the desk, tipped over)" in prompt
    assert "Expected shot size: extreme_close_up; expected camera angle: high" in prompt

    all_ok = {"characters": [], "shot_size_seen": "close_up", "camera_angle_seen": "high",
              "checks": [{"n": n, "ok": True, "seen": "as described"} for n in range(1, len(checklist) + 1)]}
    assert parse_verdict(json.dumps(all_ok), [], None, checklist, shot)["verdict"] == "pass"
    # One failed item, or one missing answer, is enough for review; the item is named in the issues.
    missing_prop = {**all_ok, "checks": [c if c["n"] != 2 else {"n": 2, "ok": False, "seen": "no statuette"}
                                         for c in all_ok["checks"]]}
    result = parse_verdict(json.dumps(missing_prop), [], None, checklist, shot)
    assert result["verdict"] == "review" and result["framing_ok"] is False
    assert "the statuette lying on the floor (by the desk, tipped over) — model thấy: no statuette." in result["issues"]
    unanswered = parse_verdict(json.dumps({**all_ok, "checks": all_ok["checks"][:-1]}), [], None, checklist, shot)
    assert unanswered["verdict"] == "review"
    broken = {**all_ok, "checks": [c if c["n"] != 5 else {"n": 5, "ok": False, "seen": "door intact"}
                                   for c in all_ok["checks"]]}
    assert parse_verdict(json.dumps(broken), [], None, checklist, shot)["continuity_ok"] is False
    # Shot size within one step passes; further away, or another camera angle, does not.
    wide = parse_verdict(json.dumps({**all_ok, "shot_size_seen": "medium"}), [], None, checklist, shot)
    assert wide["issues"] == ["Cỡ cảnh: kịch bản cần đặc tả, khung đang là trung cảnh."]
    level = parse_verdict(json.dumps({**all_ok, "camera_angle_seen": "eye level"}), [], None, checklist, shot)
    assert level["issues"] == ["Góc máy: kịch bản cần góc cao, khung đang là ngang tầm mắt."]



def test_qc_major_issues_fail_the_frame_and_minor_ones_are_kept_aside() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.frame_qc import parse_verdict, qc_checklist

    shot = SimpleNamespace(composition="teacup screen-left, pill bottle screen-right", action_start="",
                           shot_size="close_up", camera_angle="high")
    checklist = qc_checklist(shot)
    ok = {"characters": [], "checks": [{"n": n, "ok": True, "seen": "yes"} for n in range(1, len(checklist) + 1)]}
    minor = parse_verdict(json.dumps({**ok, "issues": [{"text": "watch hidden by the sleeve", "severity": "minor"}]}),
                          [], None, checklist, shot)
    assert minor["verdict"] == "pass" and minor["issues"] == [] and minor["minor_issues"] == ["watch hidden by the sleeve"]
    major = parse_verdict(json.dumps({**ok, "issues": [{"text": "armchair is brown, the set's is green",
                                                        "severity": "major"}]}), [], None, checklist, shot)
    assert major["verdict"] == "review" and major["issues"] == ["armchair is brown, the set's is green"]


async def test_a_scene_master_frame_sets_the_room_of_the_other_first_frames(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    scene = [s for s in shots if s["scene_id"] == shots[-1]["scene_id"]]
    assert len(scene) >= 2
    master, other = scene[0], scene[1]
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{master['id']}/first-frame-image",
                             json={"connection_id": cid})).json()
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    patched = await client.patch(f"/api/v1/projects/{pid}/shots/{master['id']}", json={"is_scene_master": True})
    assert patched.status_code == 200, patched.text
    assert next(s for s in await _shots(client, pid) if s["id"] == master["id"])["is_scene_master"] is True
    master_frame = next(s for s in await _shots(client, pid) if s["id"] == master["id"])["first_frame_asset_id"]

    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{other['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    refs = frame["reference_asset_ids"]
    assert master_frame in refs
    assert f"Image {refs.index(master_frame) + 1} is the master frame of this place" in frame["prompt"]
    # The shot before it says how it ended; the new frame starts from there.
    assert f"which ended with: {master['action_end'].rstrip('.')}" in frame["prompt"]
    assert "do not copy any person from it" in frame["prompt"]
    assert "Nobody else appears." in frame["prompt"] or "No people are in the frame." in frame["prompt"]

    # One master per scene: marking another shot clears the first.
    await client.patch(f"/api/v1/projects/{pid}/shots/{other['id']}", json={"is_scene_master": True})
    flags = {s["id"]: s["is_scene_master"] for s in await _shots(client, pid)}
    assert flags[other["id"]] is True and flags[master["id"]] is False


def test_first_frame_prompts_spell_out_the_shot_size() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.reference_prompts import shot_first_frame_prompt

    shot = SimpleNamespace(first_frame_prompt="", action_start="Kenji clenches his fist", action="", shot_size="close_up",
                           camera_angle="low", composition="", emotion="", outfit_overrides={}, subject_codes=[],
                           location_code="", lighting="", prop_codes=[])
    prompt = shot_first_frame_prompt(shot, {}, None)
    assert "Framing: close-up: the face (or the object) fills most of the frame" in prompt
    # No cast: nobody may be drawn (the master frame's people included).
    assert "No people are in the frame." in prompt
    assert "low angle: the camera looks up at the subject" in prompt


def test_every_attached_image_gets_a_role_note_in_its_position() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.reference_prompts import reference_role_notes
    from muse_orchestrator.services.reference_selection import Slot

    entries = {
        "char_kenji": SimpleNamespace(entry_type="character", display_name="Kenji", reference_asset_ids=["ast_kenji"]),
        "loc_library": SimpleNamespace(entry_type="location", display_name="Library", reference_asset_ids=["ast_sheet"]),
        "prop_clock": SimpleNamespace(entry_type="prop", display_name="Desk clock", reference_asset_ids=["ast_clock"]),
    }
    slots = [
        Slot("ast_style", "style", "style image"),
        Slot("ast_view", "operator_shot", "operator image (layout)"),
        Slot("ast_kenji", "character", "speaker: legacy", "char_kenji"),
        Slot("ast_clock", "prop", "key prop sheet"),
    ]
    notes = reference_role_notes(slots, entries, {"ast_view": "layout"}).splitlines()
    # The style image keeps its own note at the top of the prompt; every other image is named by position.
    assert [line.split(" ", 2)[1] for line in notes] == ["2", "3", "4"]
    assert notes[0].startswith("Image 2 sets the layout of the place for this shot")
    assert notes[1].startswith("Image 3 is the identity reference of Kenji: keep the face")
    assert notes[2].startswith("Image 4 is the reference of Desk clock: keep its shape")

    sheet = reference_role_notes([Slot("ast_sheet", "location", "location sheet (no scene master)")], entries, {})
    # The location sheet used to go out with no word; it must not set the camera or bring people in.
    assert sheet.startswith("Image 1 is the set reference of Library: keep its walls, doors, windows")
    assert "the camera position, framing, time of day and lighting follow this shot's description" in sheet
    assert "do not copy any person from it" in sheet
    pose = reference_role_notes([Slot("ast_pose", "operator_shot", "operator image (pose)")], entries, {})
    assert pose.startswith("Image 1 shows a pose only")


def test_the_place_keeps_its_light_when_the_shot_adds_its_own() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.reference_prompts import shot_first_frame_prompt

    library = SimpleNamespace(entry_type="location", display_name="Library", immutable_traits="oak desk by the window",
                              mutable_attributes={"lighting_rule": "flat green desk-lamp light and blue night window light"},
                              reference_asset_ids=[])

    def prompt(lighting: str) -> str:
        shot = SimpleNamespace(first_frame_prompt="", action_start="Kenji waits", action="", shot_size="medium",
                               camera_angle="eye_level", composition="", emotion="", outfit_overrides={}, subject_codes=[],
                               location_code="loc_library", lighting=lighting, prop_codes=[])
        return shot_first_frame_prompt(shot, {"loc_library": library}, None)

    assert "Lighting: flat green desk-lamp light and blue night window light." in prompt("")
    added = prompt("a white lightning flash fills the room")
    assert "Lighting: a white lightning flash fills the room." in added
    assert ("The place's own light stays the same (its direction and colours): flat green desk-lamp light and "
            "blue night window light.") in added
    # Said once when the shot already repeats the place's light.
    same = prompt("flat green desk-lamp light and blue night window light, a little dimmer")
    assert same.count("flat green desk-lamp light") == 1


def test_qc_compares_the_frame_with_the_scene_master_and_the_previous_shot() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.frame_qc import parse_verdict, qc_checklist, qc_images, qc_location, qc_prompt

    shot = SimpleNamespace(composition="Kenji screen-right by the fireplace", action_start="", shot_size="medium",
                           camera_angle="eye_level", location_code="loc_library", subject_codes=[],
                           outfit_overrides={}, emotion="")
    library = SimpleNamespace(display_name="Library", immutable_traits="armchair in dark brown leather",
                              reference_asset_ids=["ast_sheet"])
    location = qc_location(shot, {"loc_library": library}, "ast_master")
    # The master frame replaces the generic set sheet and comes first.
    assert qc_images([], location, "ast_master") == [
        ("the master frame of this place (the same room; camera, time of day and lighting may differ)", "ast_master")]
    assert qc_images([], qc_location(shot, {"loc_library": library}))[0][1] == "ast_sheet"
    checklist = qc_checklist(shot, "", library, "Kenji drops the teacup")
    assert checklist[-2] == {"group": "previous", "item": "consistent with how the previous shot ended: Kenji drops the teacup"}
    prompt = qc_prompt(shot, [], "", "", location, "Kenji drops the teacup", "ast_master")
    assert "image 2 = the master frame of this place" in prompt
    answers = [{"n": n, "ok": c["group"] != "previous", "seen": "teacup still in hand"} for n, c in enumerate(checklist, 1)]
    result = parse_verdict(json.dumps({"characters": [], "checks": answers}), [], None, checklist, shot)
    assert result["verdict"] == "review" and result["continuity_ok"] is False



async def test_a_scene_without_a_master_uses_the_master_of_its_location() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.continuity_state import scene_neighbours

    def shot(sid, scene, seq, loc, master=False, frame=None, end=""):
        return SimpleNamespace(id=sid, project_id="p", scene_id=scene, sequence_index=seq, location_code=loc,
                               is_scene_master=master, first_frame_asset_id=frame, action_end=end)

    shots = [
        shot("a", "s1", 1, "library", master=True, frame="ast_lib_master"),
        shot("b", "s2", 2, "hallway", master=True, frame="ast_hall_master"),
        shot("c", "s3", 3, "library", end="Kogoro sits down"),
        shot("d", "s3", 4, "library"),
        shot("e", "s4", 5, "library", master=True, frame="ast_lib_s4"),
        shot("f", "s4", 6, "library"),
    ]
    repo = SimpleNamespace(list_project_shots=lambda _pid: _async(shots))
    assert await scene_neighbours(repo, shots[3]) == ("Kogoro sits down", "ast_lib_master")
    # The scene's own master wins over another scene's; a master never references itself.
    assert await scene_neighbours(repo, shots[5]) == ("", "ast_lib_s4")
    assert await scene_neighbours(repo, shots[0]) == ("", "ast_lib_s4")


async def _async(value):
    return value


async def test_each_qc_request_gets_its_own_worker_job() -> None:
    from muse_orchestrator.services.arq_dispatch import enqueue_frame_qc_batch

    class Redis:
        def __init__(self) -> None:
            self.ids: list[str] = []

        async def enqueue_job(self, _name, *_args, _job_id):
            # ARQ returns None for a job id it already holds.
            if _job_id in self.ids:
                return None
            self.ids.append(_job_id)
            return object()

    redis = Redis()
    # Checking the same shots twice queues two jobs; a reused id was dropped as a duplicate.
    assert await enqueue_frame_qc_batch(redis, "proj", ["sht_a", "sht_b"]) is True
    assert await enqueue_frame_qc_batch(redis, "proj", ["sht_a", "sht_b"]) is True
    assert len(set(redis.ids)) == 2


def test_a_lost_qc_check_can_be_queued_again() -> None:
    from datetime import datetime, timedelta, timezone

    from muse_orchestrator.application.frame_qc_service import qc_in_progress

    now = datetime(2026, 10, 30, 14, 0, tzinfo=timezone.utc)
    queued = {"state": "queued", "queued_at": (now - timedelta(minutes=5)).isoformat()}
    assert qc_in_progress(queued, now) is True
    # Queued an hour ago and never picked up: the worker job was lost, a new check may start.
    assert qc_in_progress({**queued, "queued_at": (now - timedelta(hours=1)).isoformat()}, now) is False
    assert qc_in_progress({"state": "done"}, now) is False



async def test_an_image_already_in_the_project_is_refused_as_a_duplicate(env) -> None:
    """muse.ai attached an earlier file from its workspace instead of rendering (2026-10-30)."""
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = (await _shots(client, pid))[0]
    url = f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image"
    first = (await client.post(url, json={"connection_id": cid})).json()["id"]
    repeated = FakeImageProvider([DONE])
    repeated.repeat = _png(9_999)
    assert await _run(maker, first, repeated) == "succeeded"
    second = (await client.post(url, json={"connection_id": cid})).json()["id"]
    same_again = FakeImageProvider([DONE])
    same_again.repeat = _png(9_999)
    assert await _run(maker, second, same_again) == "failed"
    async with maker() as session:
        job = await session.get(ReferenceImageJob, second)
        assert "duplicate_result" in (job.error_message_redacted or "") and job.result_asset_id is None
        assert (await session.execute(select(func.count(Asset.id)).where(Asset.sha256 == hashlib.sha256(_png(9_999)).hexdigest()))).scalar_one() == 1


async def test_operator_images_over_the_cap_block_the_first_frame(env) -> None:
    """Spec 6.4: the operator's images are never cut; over a cap that request sends nothing."""
    client, maker, _pool = env
    pid, cid = await _setup(client)
    images = [await _bible_reference(client, maker, pid, cid, "char_conan_edogawa") for _ in range(5)]
    shot = next(s for s in await _shots(client, pid) if "char_conan_edogawa" in s["subject_codes"])

    async def lint_for(refs: list[str]) -> set[tuple[str, str, str]]:
        patched = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"reference_asset_ids": refs})
        assert patched.status_code == 200, patched.text
        return {(i["code"], i["severity"], i["field"]) for i in patched.json()["lint_report"] if i["code"].startswith("OPERATOR_")}

    exceed, fill = "OPERATOR_REFERENCES_EXCEED_BUDGET", "OPERATOR_REFERENCES_FILL_BUDGET"
    assert await lint_for(images) == {(exceed, "blocker", "reference_asset_ids.still"), (exceed, "blocker", "reference_asset_ids.video")}
    single = await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image", json={"connection_id": cid})
    assert single.status_code == 422 and single.json()["category"] == "operator_references_exceed_budget"
    batch = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid, "skip_logic_review": True, "shot_ids": [shot["id"]]})
    assert batch.json()["skipped"] == [{"shot_id": shot["id"], "reason": "operator_references_exceed_budget"}]

    # Four untagged images: exactly the still cap (no style image here) but over the video cap. The
    # first frame is sent; only the video is blocked.
    assert await lint_for(images[:4]) == {(fill, "warning", "reference_asset_ids.still"), (exceed, "blocker", "reference_asset_ids.video")}
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image", json={"connection_id": cid})).json()
    assert job["reference_asset_ids"] == images[:4]
    # Retagging two as pose (still images only) lets the video run (spec 13.3).
    tags = {"shot_state": {"reference_tags": {images[2]: "pose", images[3]: "pose"}}}
    patched = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json=tags)
    assert not [i for i in patched.json()["lint_report"] if i["code"] == exceed]



async def test_a_story_bible_request_over_the_cap_is_refused(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    style_image, *chosen = [await _bible_reference(client, maker, pid, cid, "char_conan_edogawa") for _ in range(5)]
    async with maker() as session:  # the style image goes first in every image request
        style = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == pid, StoryBibleEntry.entry_type == "style"))).scalar_one()
        style.reference_asset_ids = [style_image]
        await session.commit()
    url = f"/api/v1/projects/{pid}/story-bible/char_ran_mori/reference-images"
    refused = await client.post(url, json={"connection_id": cid, "reference_asset_ids": chosen})
    assert refused.status_code == 422 and refused.json()["category"] == "operator_references_exceed_budget"
    accepted = await client.post(url, json={"connection_id": cid, "reference_asset_ids": chosen[:3]})
    assert accepted.status_code == 202 and len(accepted.json()["reference_asset_ids"]) == 4


def test_check_images_are_labelled_in_the_order_they_are_sent() -> None:
    from muse_orchestrator.services.frame_qc import qc_prompt, qc_selected_images
    from muse_orchestrator.services.reference_selection import CastMember, select_check

    entries = {"char_a": _entry("char_a", "character", ["ra"]), "char_b": _entry("char_b", "character", ["rb"]),
               "loc": _entry("loc", "location", ["rl"])}
    location = ("loc", entries["loc"], "master")
    shot = SimpleNamespace(composition="hero on the left; window behind him", action_start="", shot_size="medium", camera_angle="eye_level",
                           subject_codes=["char_a", "char_b"], first_frame_prompt="", location_code="loc")
    two = select_check(cast=[CastMember("char_a", 3, "ra"), CastMember("char_b", 1, "rb")], master="master",
                       location="rl", set_checked=True)
    labelled = qc_selected_images(two, entries, location)
    assert [ref for _label, ref in labelled] == ["ra", "rb"]  # no master with two characters
    prompt = qc_prompt(shot, [], images=labelled)
    assert "(or the master frame)" not in prompt
    one = select_check(cast=[CastMember("char_a", 3, "ra")], master="master", location="rl", set_checked=True)
    labelled = qc_selected_images(one, entries, location)
    assert [ref for _label, ref in labelled] == ["ra", "master"] and "master frame" in labelled[1][0]
    assert "(or the master frame)" in qc_prompt(shot, [], images=labelled)


# --- automatic first-frame QC and the batch gate (docs/research/2026-12-10-muse-open-source-upgrade.md A1) ---


async def test_a_drawn_first_frame_is_queued_for_the_vision_check(env, monkeypatch) -> None:
    from muse_orchestrator.application.frame_qc_service import FrameQcService
    from muse_orchestrator.core.config import settings

    client, maker, _pool = env
    pid, cid = await _setup(client)
    await _bible_reference(client, maker, pid, cid, "char_conan_edogawa")
    shot = next(s for s in await _shots(client, pid) if "char_conan_edogawa" in s["subject_codes"])
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                             json={"connection_id": cid})).json()
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"

    async with maker() as session:
        service = FrameQcService(StudioRepository(session))
        # Failed jobs and unknown ids queue nothing.
        assert await service.stage_after_first_frames({job["id"]: "failed", "rij_missing": "succeeded"}) == {}
        monkeypatch.setattr(settings, "auto_first_frame_qc", False)
        assert await service.stage_after_first_frames({job["id"]: "succeeded"}) == {}
        monkeypatch.setattr(settings, "auto_first_frame_qc", True)
        assert await service.stage_after_first_frames({job["id"]: "succeeded"}) == {pid: [shot["id"]]}
    qc = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert (qc["state"], qc["current"]) == ("queued", True)


async def test_the_batch_gate_holds_shots_whose_first_frame_has_not_passed(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    body = {"connection_id": cid, "model_id": "muse-video", "shot_ids": [shot["id"]], "require_first_frame_qc": True}

    held = (await client.post(f"/api/v1/projects/{pid}/batch/launch", json=body)).json()
    assert held["blocked_shot_ids"] == [shot["id"]] and held["enqueued_count"] == 0
    assert [w["code"] for w in held["warnings"]] == ["first_frame_qc_not_passed"]

    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        record.first_frame_qc = {"state": "done", "verdict": "review", "asset_id": record.first_frame_asset_id}
        await session.commit()
    assert (await client.post(f"/api/v1/projects/{pid}/batch/launch", json=body)).json()["blocked_shot_ids"] == [shot["id"]]

    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        record.first_frame_qc = {"state": "done", "verdict": "pass", "asset_id": record.first_frame_asset_id,
                                 "qc_version": 1}
        await session.commit()
    # A pass from an earlier QC version does not count.
    assert (await client.post(f"/api/v1/projects/{pid}/batch/launch", json=body)).json()["blocked_shot_ids"] == [shot["id"]]
    from muse_orchestrator.application.frame_qc_service import QC_VERSION

    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        record.first_frame_qc = {"state": "done", "verdict": "pass", "asset_id": record.first_frame_asset_id,
                                 "qc_version": QC_VERSION}
        await session.commit()
    passed = (await client.post(f"/api/v1/projects/{pid}/batch/launch", json=body)).json()
    assert passed["blocked_shot_ids"] == [] and passed["enqueued_count"] == 1
    assert passed["warnings"] == [] or all(w["code"] != "first_frame_qc_not_passed" for w in passed["warnings"])


async def test_a_still_camera_take_is_a_new_request(env, monkeypatch) -> None:
    """Making a push-in at export changes the motion prompt, so the queue must not hand back the old take."""
    from muse_orchestrator.core.config import settings

    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    patched = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"camera_motion": "push_in slow"})
    assert patched.status_code == 200, patched.text
    body = {"shot_id": shot["id"], "connection_id": cid, "model_id": "muse-video", "task_type": "video"}

    first = (await client.post("/api/v1/queue/tasks", json=body)).json()
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        assert any(i.get("code") == "POST_CAMERA_MOVE" for i in record.lint_report_json)
        hash_before = record.prompt_hash
    assert (await client.post(f"/api/v1/queue/tasks/{first['id']}/cancel")).status_code == 200

    monkeypatch.setattr(settings, "post_camera_moves", False)
    # Recompile with the setting off: same prompt hash, different motion prompt.
    from muse_orchestrator.application.pipeline_service import PipelineService

    async with maker() as session:
        await PipelineService(StudioRepository(session)).recompile_project_shots(pid)
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        assert not any(i.get("code") == "POST_CAMERA_MOVE" for i in record.lint_report_json)
        assert record.prompt_hash == hash_before
    second = (await client.post("/api/v1/queue/tasks", json=body)).json()
    assert second["id"] != first["id"]


async def test_a_frame_in_review_is_redrawn_with_the_findings_then_the_best_is_kept(env, monkeypatch) -> None:
    # Production gate (2026-12-18): 5 of 6 frames of "Tiệm sách cũ" were in review and went to video.
    from muse_orchestrator.application.frame_qc_service import FrameQcService
    from muse_orchestrator.core.config import settings

    monkeypatch.setattr(settings, "first_frame_redraws", 1)
    client, maker, pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    first_asset = shot["first_frame_asset_id"]
    await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid, "shot_ids": [shot["id"]]})
    review = json.dumps({"verdict": "review", "framing_ok": False, "continuity_ok": True,
                         "issues": [{"text": "Ran stands still facing the camera instead of walking", "severity": "major"}],
                         "characters": []})
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: FakeChat([review]))
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}
        jobs = await service.stage_redraws(pid, [shot["id"]])
    assert len(jobs) == 1
    job = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{jobs[0]}")).json()
    assert "Draw the frame again" in job["prompt"] and "Ran stands still facing the camera" in job["prompt"]
    async with maker() as session:
        record = await session.get(ShotRecord, shot["id"])
        assert record.first_frame_qc["redraw"]["attempts"] == 1

    # The redraw is drawn and checked again; it has two faults, so the first frame (one fault) is kept.
    assert await _run(maker, jobs[0], FakeImageProvider([DONE])) == "succeeded"
    await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid, "shot_ids": [shot["id"]]})
    worse = json.dumps({"verdict": "review", "framing_ok": False, "continuity_ok": False,
                        "issues": [{"text": "a", "severity": "major"}, {"text": "b", "severity": "major"}],
                        "characters": []})
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: FakeChat([worse]))
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}
        assert await service.stage_redraws(pid, [shot["id"]]) == []
        record = await session.get(ShotRecord, shot["id"])
        assert record.first_frame_asset_id == first_asset
        assert record.first_frame_qc["redraw"]["closed"] is True


async def test_first_frames_wait_for_a_current_logic_review_without_blockers(env) -> None:
    # Production gate (2026-12-18): frames drawn from an unreviewed script lost a character.
    client, maker, _pool = env
    pid, cid = await _setup(client)
    missing = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid})
    assert missing.status_code == 422 and missing.json()["category"] == "logic_review_missing"

    async with maker() as session:
        from muse_orchestrator.application.script_logic_service import ScriptLogicService
        from muse_orchestrator.models.domain import Project
        service = ScriptLogicService(StudioRepository(session))
        definitions, blocks, numbers = await service._digest(pid)
        from muse_orchestrator.services import script_logic
        project = await session.get(Project, pid)
        project.logic_review = {"state": "done", "script_hash": script_logic.script_hash(definitions, blocks),
                                "issues": [{"shot_number": 2, "severity": "blocker", "category": "presence"}]}
        await session.commit()
    blocked = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid})
    assert blocked.status_code == 422 and blocked.json()["category"] == "logic_review_blockers"
    assert "shot 2" in blocked.json()["detail"]
    skipped = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                                json={"connection_id": cid, "skip_logic_review": True})
    assert skipped.status_code == 202

    async with maker() as session:
        project = await session.get(Project, pid)
        project.logic_review = {**project.logic_review, "issues": []}
        await session.commit()
    assert (await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": cid, "only_missing": False})).status_code == 202
