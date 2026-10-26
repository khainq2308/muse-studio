"""Concurrent dispatch steps must not exceed a connection's max_concurrency.

Runs on a file-backed SQLite database: ``:memory:`` shares one connection, which hides the
race (the count and the state change of two steps never interleave across connections).
"""
from __future__ import annotations

import asyncio
import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_dispatch_slot_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402 -- env must be set before import
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base, GenerationTaskRecord, QueueTaskState  # noqa: E402
from muse_orchestrator.providers.base import ProviderTask  # noqa: E402
from muse_orchestrator.services import generation_queue  # noqa: E402
from muse_orchestrator.services.generation_queue import (  # noqa: E402
    DISPATCH_ORDER_STALE_SECONDS,
    GenerationQueueService,
)

SCRIPT = """
SCENE 1: Chase
SHOT 1: Hero leaps
- Action: Leaps across neon gap
SHOT 2: Hero lands
- Action: Rolls onto concrete roof
"""


class _SlowGateway:
    def __init__(self) -> None:
        self.dispatched: list[str] = []

    async def generate_video(self, request) -> ProviderTask:
        self.dispatched.append(request.shot_id)
        await asyncio.sleep(0.2)
        return ProviderTask(external_task_id=f"ext_{len(self.dispatched)}", status="running")


class _NoopPool:
    async def enqueue_job(self, *args, **kwargs):
        return object()


@pytest.fixture()
async def env(monkeypatch, tmp_path):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'slots.db'}", connect_args={"timeout": 30}
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)
    gateway = _SlowGateway()
    monkeypatch.setattr(generation_queue, "build_provider", lambda conn, account=None: gateway)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _NoopPool()
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, gateway
    finally:
        app.dependency_overrides.clear()
        if previous_pool is None:
            if hasattr(app.state, "arq_pool"):
                delattr(app.state, "arq_pool")
        else:
            app.state.arq_pool = previous_pool
        await engine.dispose()


async def _enqueue(client: AsyncClient, *, shot_order: tuple[int, ...] = (1, 2),
                   priorities: dict[int, int] | None = None) -> list[str]:
    """Create a 2-shot project and enqueue its shots in ``shot_order``; return task ids in that order."""
    pid = (await client.post("/api/v1/projects", json={"name": "slots"})).json()["id"]
    cid = (await client.post("/api/v1/connections", json={
        "name": "mock-slots", "provider_type": "mock", "base_url": "http://localhost:8080",
        "api_key": "sk-slots-secret-123456", "max_concurrency": 1})).json()["id"]
    await client.post(f"/api/v1/projects/{pid}/scripts/import",
                      json={"raw_content": SCRIPT, "auto_apply_proposal": True})
    shots = {s["sequence_index"]: s for s in (await client.get(f"/api/v1/projects/{pid}/shots")).json()}
    task_ids = []
    for index in shot_order:
        body = {"shot_id": shots[index]["id"], "connection_id": cid}
        if priorities and index in priorities:
            body["priority"] = priorities[index]
        response = await client.post("/api/v1/queue/tasks", json=body)
        assert response.status_code == 201, response.text
        task_ids.append(response.json()["id"])
    return task_ids


async def _step(maker, task_id: str) -> GenerationTaskRecord:
    async with maker() as db:
        return await GenerationQueueService.step_task(db, task_id)


async def test_concurrent_dispatches_respect_max_concurrency(env) -> None:
    client, maker, gateway = env
    task_ids = await _enqueue(client)

    await asyncio.gather(*(_step(maker, task_id) for task_id in task_ids))

    assert len(gateway.dispatched) == 1
    async with maker() as db:
        states = sorted(
            (await db.execute(select(GenerationTaskRecord.state).where(GenerationTaskRecord.id.in_(task_ids))))
            .scalars().all()
        )
    assert states == sorted([QueueTaskState.RUNNING, QueueTaskState.QUEUED])


async def test_free_slot_goes_to_the_earliest_shot(env) -> None:
    client, maker, gateway = env
    shot2_task, shot1_task = await _enqueue(client, shot_order=(2, 1))

    waiting = await _step(maker, shot2_task)
    assert waiting.state == QueueTaskState.QUEUED
    assert waiting.history_log[-1] == "Waiting for 1 earlier queued task(s) on this connection."
    # Re-checks while waiting do not repeat the same history line.
    again = await _step(maker, shot2_task)
    assert again.history_log == waiting.history_log
    assert gateway.dispatched == []

    first = await _step(maker, shot1_task)
    assert first.state == QueueTaskState.RUNNING
    assert len(gateway.dispatched) == 1


async def test_higher_priority_task_goes_before_shot_order(env) -> None:
    client, maker, gateway = env
    shot1_task, shot2_task = await _enqueue(client, priorities={2: 80})

    assert (await _step(maker, shot1_task)).state == QueueTaskState.QUEUED
    assert (await _step(maker, shot2_task)).state == QueueTaskState.RUNNING


async def test_stale_earlier_task_does_not_block_the_queue(env) -> None:
    client, maker, gateway = env
    shot1_task, shot2_task = await _enqueue(client)
    async with maker() as db:
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == shot1_task)
            .values(updated_at=datetime.now(timezone.utc) - timedelta(seconds=DISPATCH_ORDER_STALE_SECONDS + 60))
        )
        await db.commit()

    assert (await _step(maker, shot2_task)).state == QueueTaskState.RUNNING
