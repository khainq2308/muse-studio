"""retry-failed model/connection contract.

The previous task's model id is only meaningful on the connection it ran on. A retry on a
different connection must not replay it (another gateway would reject it or run an
unintended model); it needs an explicit ``model_id``. Everything is validated before the
first task is created.
"""
from __future__ import annotations

import os
import tempfile

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_retry_model_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Base,
    GenerationTaskRecord,
    QueueTaskState,
    ShotGenerationState,
    ShotRecord,
)
from tests.test_mock_provider_gate import _connection  # noqa: E402



class _FakePool:
    async def enqueue_job(self, *args, **kwargs):
        return object()

    async def aclose(self) -> None:
        return None


@pytest.fixture()
async def client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _FakePool()
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
            ac.maker = maker  # type: ignore[attr-defined]
            yield ac
    finally:
        app.dependency_overrides.clear()
        if previous is None:
            if hasattr(app.state, "arq_pool"):
                delattr(app.state, "arq_pool")
        else:
            app.state.arq_pool = previous


SCRIPT = "SCENE 1: Roof\nSHOT 1: Hero looks out\n- Action: Wind\nSHOT 2: Hero turns\n- Action: Dust\n"


async def _project(client: AsyncClient) -> tuple[str, list[str]]:
    pid = (await client.post("/api/v1/projects", json={"name": "Retry"})).json()["id"]
    await client.post(
        f"/api/v1/projects/{pid}/scripts/import",
        json={"raw_content": SCRIPT, "auto_apply_proposal": True},
    )
    shots = (await client.get(f"/api/v1/projects/{pid}/shots")).json()
    return pid, [s["id"] for s in shots]


async def _fail(client: AsyncClient, shot_id: str, task_id: str | None) -> None:
    async with client.maker() as db:  # type: ignore[attr-defined]
        if task_id is not None:
            (await db.get(GenerationTaskRecord, task_id)).state = QueueTaskState.FAILED
        (await db.get(ShotRecord, shot_id)).generation_state = ShotGenerationState.FAILED
        await db.commit()


async def _failed_task(client: AsyncClient, shot_id: str, conn_id: str, model_id: str) -> str:
    created = await client.post(
        "/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id, "model_id": model_id}
    )
    assert created.status_code == 201, created.text
    await _fail(client, shot_id, created.json()["id"])
    return created.json()["id"]


async def _task_count(client: AsyncClient) -> int:
    async with client.maker() as db:  # type: ignore[attr-defined]
        return (await db.execute(select(func.count()).select_from(GenerationTaskRecord))).scalar_one()


async def _latest(client: AsyncClient, shot_id: str) -> GenerationTaskRecord:
    async with client.maker() as db:  # type: ignore[attr-defined]
        rows = (
            await db.execute(select(GenerationTaskRecord).where(GenerationTaskRecord.shot_id == shot_id))
        ).scalars().all()
    return max(rows, key=lambda t: t.created_at)


async def test_same_connection_reuses_the_previous_model(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    conn = await _connection(client, "muse2api", "a")
    await _failed_task(client, shot, conn, "veo-3")
    for params in ({}, {"connection_id": conn}):
        resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params=params)
        assert resp.status_code == 200, resp.text
        latest = await _latest(client, shot)
        assert (latest.connection_id, latest.model_id) == (conn, "veo-3")
        await _fail(client, shot, latest.id)


async def test_different_connection_without_model_id_is_rejected_before_any_task(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    conn_a = await _connection(client, "muse2api", "a")
    conn_b = await _connection(client, "muse2api", "b")
    await _failed_task(client, shot, conn_a, "veo-3")
    before = await _task_count(client)

    resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn_b})

    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "retry_precondition_failed"
    assert [e["shot_id"] for e in detail["shots"]] == [shot]
    assert "model_id" in detail["shots"][0]["message"]
    assert await _task_count(client) == before


async def test_explicit_model_id_is_applied_on_a_different_connection(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    conn_a = await _connection(client, "muse2api", "a")
    conn_b = await _connection(client, "muse2api", "b")
    await _failed_task(client, shot, conn_a, "veo-3")

    resp = await client.post(
        f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn_b, "model_id": "sora-2"}
    )

    assert resp.status_code == 200, resp.text
    latest = await _latest(client, shot)
    assert (latest.connection_id, latest.model_id) == (conn_b, "sora-2")


async def test_explicit_model_id_overrides_the_previous_model_on_the_same_connection(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    conn = await _connection(client, "muse2api", "a")
    await _failed_task(client, shot, conn, "veo-3")

    resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"model_id": "veo-3.1"})

    assert resp.status_code == 200, resp.text
    assert (await _latest(client, shot)).model_id == "veo-3.1"


async def test_shot_without_history_needs_only_the_explicit_model_for_a_real_connection(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    conn = await _connection(client, "muse2api", "a")
    await _fail(client, shot, None)

    missing = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn})
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == "retry_precondition_failed"

    ok = await client.post(
        f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn, "model_id": "veo-3"}
    )
    assert ok.status_code == 200, ok.text
    assert (await _latest(client, shot)).model_id == "veo-3"


async def test_shot_without_history_on_a_mock_connection_needs_no_model(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    mock = await _connection(client, "mock", "m")
    await _fail(client, shot, None)

    resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": mock})

    assert resp.status_code == 200, resp.text
    assert (await _latest(client, shot)).model_id == "muse-video-mock-v1"


async def test_switching_from_a_real_connection_to_mock_does_not_replay_the_real_model(client: AsyncClient) -> None:
    pid, (shot, _) = await _project(client)
    real = await _connection(client, "muse2api", "a")
    mock = await _connection(client, "mock", "m")
    await _failed_task(client, shot, real, "veo-3")

    resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": mock})

    assert resp.status_code == 200, resp.text
    latest = await _latest(client, shot)
    assert (latest.connection_id, latest.model_id) == (mock, "muse-video-mock-v1")


async def test_retry_is_all_or_nothing_when_one_shot_needs_a_model(client: AsyncClient) -> None:
    pid, (shot1, shot2) = await _project(client)
    conn_a = await _connection(client, "muse2api", "a")
    conn_b = await _connection(client, "muse2api", "b")
    await _failed_task(client, shot1, conn_a, "veo-3")
    await _failed_task(client, shot2, conn_b, "sora-2")
    before = await _task_count(client)

    resp = await client.post(f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn_b})

    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert [e["shot_id"] for e in detail["shots"]] == [shot1]
    assert await _task_count(client) == before

    # With an explicit model every shot is retried on the chosen connection.
    ok = await client.post(
        f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn_b, "model_id": "sora-2"}
    )
    assert ok.status_code == 200 and ok.json()["retried_count"] == 2
    assert await _task_count(client) == before + 2


async def _take_for(client: AsyncClient, pid: str, shot_id: str, task_id: str) -> str:
    from muse_orchestrator.models.domain import Asset, ShotTakeRecord

    async with client.maker() as db:  # type: ignore[attr-defined]
        task = await db.get(GenerationTaskRecord, task_id)
        db.add(Asset(
            id="asset_rt1", project_id=pid, asset_type="video", filename="v.mp4",
            storage_rel_path="x/rt.mp4", mime_type="video/mp4", size_bytes=1, sha256="0" * 64,
        ))
        await db.flush()
        db.add(ShotTakeRecord(
            id="take_rt1", project_id=pid, shot_id=shot_id, take_number=1, task_id=task_id,
            asset_id="asset_rt1", model_id=task.model_id, prompt_hash=task.prompt_hash,
        ))
        await db.commit()
    return "take_rt1"


async def test_flag_continuity_regenerate_on_another_connection_does_not_replay_the_take_model(
    client: AsyncClient,
) -> None:
    pid, (shot, _) = await _project(client)
    conn_a = await _connection(client, "muse2api", "a")
    conn_b = await _connection(client, "muse2api", "b")
    task_id = await _failed_task(client, shot, conn_a, "veo-3")
    take_id = await _take_for(client, pid, shot, task_id)
    url = f"/api/v1/projects/{pid}/shots/{shot}/takes/{take_id}/flag-continuity"
    before = await _task_count(client)

    rejected = await client.post(
        url, json={"regenerate_now": True, "connection_id": conn_b, "director_notes": "drift"}
    )

    assert rejected.status_code == 422, rejected.text
    assert "model_id" in str(rejected.json()["detail"])
    assert await _task_count(client) == before
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import ShotTakeRecord

        assert (await db.get(ShotTakeRecord, take_id)).continuity_flagged is False

    accepted = await client.post(
        url,
        json={"regenerate_now": True, "connection_id": conn_b, "model_id": "sora-2", "director_notes": "drift"},
    )
    assert accepted.status_code == 200, accepted.text
    latest = await _latest(client, shot)
    assert (latest.connection_id, latest.model_id) == (conn_b, "sora-2")
