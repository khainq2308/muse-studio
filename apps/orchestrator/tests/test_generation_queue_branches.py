"""Direct tests for generation_queue branches that had no coverage: account-pool gating,
a pinned account that disappeared, schedule-token staleness and an unexpired dispatch lease."""
from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_queue_branches_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Base,
    ConnectionAccount,
    GenerationDispatchLeaseRecord,
    GenerationTaskRecord,
    QueueTaskState,
    ShotGenerationState,
    ShotRecord,
)
from muse_orchestrator.services.arq_dispatch import generation_step_token  # noqa: E402
from muse_orchestrator.services.generation_queue import (  # noqa: E402
    GenerationQueueService,
    StaleGenerationStepJob,
    dispatch_lease_seconds,
)


class _FakePool:
    async def enqueue_job(self, *args, **kwargs):
        return object()

    async def aclose(self) -> None:
        return None


@pytest.fixture()
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _FakePool()
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker
    finally:
        app.dependency_overrides.clear()
        if previous is None:
            if hasattr(app.state, "arq_pool"):
                delattr(app.state, "arq_pool")
        else:
            app.state.arq_pool = previous
        await engine.dispose()


async def _task(client: AsyncClient, *, accounts: int = 0) -> tuple[str, str, str, list[str]]:
    """Return (task_id, shot_id, connection_id, account_ids) for a fresh queued mock task."""
    pid = (await client.post("/api/v1/projects", json={"name": "Branches"})).json()["id"]
    await client.post(
        f"/api/v1/projects/{pid}/scripts/import",
        json={"raw_content": "SCENE 1: Roof\nSHOT 1: Hero\n- Action: Wind\n", "auto_apply_proposal": True},
    )
    shot_id = (await client.get(f"/api/v1/projects/{pid}/shots")).json()[0]["id"]
    conn_id = (
        await client.post(
            "/api/v1/connections",
            json={"name": "pool", "provider_type": "mock", "base_url": "https://provider.example.com"},
        )
    ).json()["id"]
    account_ids: list[str] = []
    for index in range(accounts):
        created = await client.post(
            f"/api/v1/connections/{conn_id}/accounts",
            json={"label": f"acc-{index}", "api_key": f"key-{index}-secret"},
        )
        assert created.status_code == 201, created.text
        account_ids.append(created.json()["id"])
    task_id = (
        await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    ).json()["id"]
    return task_id, shot_id, conn_id, account_ids


async def test_pool_without_a_usable_account_waits_instead_of_falling_back(env) -> None:
    client, maker = env
    task_id, shot_id, conn_id, account_ids = await _task(client, accounts=1)
    patched = await client.patch(
        f"/api/v1/connections/{conn_id}/accounts/{account_ids[0]}", json={"enabled": False}
    )
    assert patched.status_code == 200

    stepped = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
    assert stepped["state"] == "queued"
    assert stepped["external_task_id"] is None  # never dispatched with connection-level keys
    assert stepped["account_used"] is None
    assert stepped["next_poll_delay_seconds"] >= 5.0
    assert any("Waiting for an enabled account" in line for line in stepped["history_log"])
    async with maker() as db:
        shot = await db.get(ShotRecord, shot_id)
        assert shot is not None and shot.generation_state == ShotGenerationState.QUEUED

    # Once an account is usable again the same task dispatches through it.
    await client.patch(f"/api/v1/connections/{conn_id}/accounts/{account_ids[0]}", json={"enabled": True})
    resumed = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
    assert resumed["state"] == "running"
    assert resumed["external_task_id"].startswith("mock_vid_")
    assert resumed["account_used"] == "acc-0"


async def test_running_task_fails_closed_when_its_pinned_account_is_gone(env) -> None:
    client, maker = env
    task_id, _, _, account_ids = await _task(client, accounts=1)
    dispatched = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
    assert dispatched["state"] == "running"
    async with maker() as db:
        task = await db.get(GenerationTaskRecord, task_id)
        assert task is not None and task.account_id_used == account_ids[0]
        account = await db.get(ConnectionAccount, account_ids[0])
        await db.delete(account)
        await db.commit()

    failed = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
    assert failed["state"] == "failed"
    assert failed["error_category"] == "pinned_account_missing"
    assert failed["retryable"] is False
    assert failed["result_asset_id"] is None


async def test_step_with_a_stale_schedule_token_does_nothing(env) -> None:
    client, maker = env
    task_id, *_ = await _task(client)
    async with maker() as db:
        task = await db.get(GenerationTaskRecord, task_id)
        assert task is not None
        current = generation_step_token(task)
    async with maker() as db:
        with pytest.raises(StaleGenerationStepJob):
            await GenerationQueueService.step_task(db, task_id, expected_schedule_token="not-" + current)
    async with maker() as db:
        task = await db.get(GenerationTaskRecord, task_id)
        assert task is not None
        assert task.state == QueueTaskState.QUEUED
        assert task.external_task_id is None
        assert generation_step_token(task) == current  # row untouched, so the live job still matches

    # The matching token proceeds and moves the row on.
    async with maker() as db:
        stepped = await GenerationQueueService.step_task(db, task_id, expected_schedule_token=current)
        assert stepped.state == QueueTaskState.RUNNING
        assert generation_step_token(stepped) != current


async def test_unexpired_dispatch_lease_defers_the_step_without_calling_the_provider(env) -> None:
    client, maker = env
    task_id, _, conn_id, _ = await _task(client)
    async with maker() as db:
        db.add(
            GenerationDispatchLeaseRecord(
                task_id=task_id,
                connection_id=conn_id,
                expires_at=datetime.now(timezone.utc) + timedelta(seconds=120),
                owner_token="someone-else",
            )
        )
        await db.commit()

    deferred = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
    assert deferred["state"] == "queued"
    assert deferred["external_task_id"] is None
    # Clamped to [1, 30] seconds so the follow-up job re-checks soon.
    assert 1.0 <= deferred["next_poll_delay_seconds"] <= 30.0
    async with maker() as db:
        assert await db.get(GenerationDispatchLeaseRecord, task_id) is not None  # not stolen


@pytest.mark.parametrize(
    ("timeout_seconds", "expected"),
    [(5.0, 180.0), (60.0, 210.0), (120.0, 330.0)],
)
def test_dispatch_lease_is_bounded_by_the_generation_job_budget(timeout_seconds: float, expected: float) -> None:
    class _Conn:
        pass

    conn = _Conn()
    conn.timeout_seconds = timeout_seconds  # type: ignore[attr-defined]
    assert dispatch_lease_seconds(conn) == expected  # type: ignore[arg-type]
