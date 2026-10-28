"""Reference image jobs (ADR-020): Story Bible references, shot first frames, conditioning."""
from __future__ import annotations

import asyncio
import hashlib
import os
import tempfile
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
from muse_orchestrator.models.domain import Asset, Base, ShotRecord, ShotTakeRecord, StoryBibleEntry  # noqa: E402
from muse_orchestrator.providers.base import (  # noqa: E402
    ErrorCategory,
    ProviderFailure,
    ProviderTask,
    ProviderTaskStatus,
    StoredMedia,
)
from muse_orchestrator.services.generation_guards import resolve_conditioning_frame  # noqa: E402
from muse_orchestrator.services.reference_prompts import (  # noqa: E402
    bible_reference_prompt,
    shot_first_frame_prompt,
    shot_reference_asset_ids,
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


class FakeImageProvider:
    """Scripted image provider: ``dispatches`` and ``polls`` are consumed in order."""

    def __init__(self, polls: list[Any], dispatches: list[Any] | None = None) -> None:
        self.polls = list(polls)
        self.dispatches = list(dispatches or [])
        self.requests: list[Any] = []
        self.cancelled: list[str] = []
        self.downloads: list[str] = []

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
        with open(path, "wb") as stream:
            stream.write(PNG)
        return StoredMedia(local_path=path, mime_type="image/png", size_bytes=len(PNG),
                           sha256=hashlib.sha256(PNG).hexdigest())


DONE = {"status": "succeeded", "result_media_url": "http://127.0.0.1:9/v1/media/img.png"}


@pytest.fixture()
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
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
    assert job["reference_asset_ids"] == [conan, room]
    assert job["prompt"].startswith("Opening frame of a film shot")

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


def test_shot_references_keep_order_skip_duplicates_and_cap_at_four() -> None:
    entries = {
        "a": _entry("a", "character", ["r_a", "r_a2"]), "b": _entry("b", "character", ["r_b"]),
        "c": _entry("c", "character", ["r_shot"]), "loc": _entry("loc", "location", ["r_loc"]),
        "p": _entry("p", "prop", ["r_p"]),
    }
    shot = SimpleNamespace(reference_asset_ids=["r_shot"], subject_codes=["a", "b", "c"], location_code="loc",
                           prop_codes=["p"])
    assert shot_reference_asset_ids(shot, entries) == ["r_shot", "r_a", "r_b", "r_loc"]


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
    assert "hero waits by the door" in prompt and "Framing: medium close-up, low." in prompt
    assert "hero look; wearing wet coat." in prompt


# --- batch of first frames ---------------------------------------------------------------------


async def test_first_frame_batch_skips_chained_shots_runs_in_order_then_skips_existing(env) -> None:
    client, maker, pool = env
    pid, cid = await _setup(client)
    first, second = await _shots(client, pid)
    async with maker() as session:
        chained = await session.get(ShotRecord, second["id"])
        chained.continuity_mode, chained.previous_shot_id = "frame_chain", first["id"]
        await session.commit()

    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid})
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

    again = (await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid})).json()
    assert again["jobs"] == []
    assert {i["shot_id"]: i["reason"] for i in again["skipped"]} == {
        first["id"]: "has_first_frame", second["id"]: "chained"}
    redo = (await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": cid, "only_missing": False})).json()
    assert [job["target_id"] for job in redo["jobs"]] == [first["id"]]


async def test_first_frame_batch_with_everything_skipped_schedules_nothing(env) -> None:
    client, _maker, pool = env
    pid, cid = await _setup(client)
    shots = await _shots(client, pid)
    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                                 json={"connection_id": cid, "shot_ids": [shots[0]["id"]]})
    assert len(response.json()["jobs"]) == 1
    pool.jobs.clear()
    again = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": cid, "shot_ids": [shots[0]["id"]]})
    assert again.json() == {
        "batch_id": None, "jobs": [], "skipped": [{"shot_id": shots[0]["id"], "reason": "job_running"}]}
    assert pool.jobs == []
    foreign = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                                json={"connection_id": cid, "shot_ids": ["sht_other"]})
    assert foreign.status_code == 422


async def test_first_frame_batch_is_capped(env, monkeypatch) -> None:
    client, _maker, _pool = env
    pid, cid = await _setup(client)
    monkeypatch.setattr(ris, "MAX_BATCH_JOBS", 1)
    response = await client.post(f"/api/v1/projects/{pid}/first-frame-images", json={"connection_id": cid})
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
