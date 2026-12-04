"""The project list orders by last activity (work inside the project), not by settings edits."""
from __future__ import annotations

import os
import tempfile
from datetime import timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_last_activity_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base, Project, StoryBibleEntry  # noqa: E402


@pytest.fixture()
async def env(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'activity.sqlite3'}", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def _project(client: AsyncClient, name: str) -> str:
    response = await client.post("/api/v1/projects", json={"name": name, "aspect_ratio": "16:9", "fps": 24})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def test_work_inside_an_older_project_puts_it_first(env) -> None:
    client, maker = env
    older = await _project(client, "Older")
    newer = await _project(client, "Newer")
    async with maker() as session:
        newer_updated = (await session.get(Project, newer)).updated_at
        # A DNA edit in the older project after the newer project was last touched.
        session.add(
            StoryBibleEntry(
                id="bib_activity",
                project_id=older,
                entry_type="character",
                code_name="hero",
                display_name="Hero",
                updated_at=newer_updated + timedelta(minutes=5),
            )
        )
        await session.commit()

    listed = (await client.get("/api/v1/projects")).json()

    assert [project["id"] for project in listed] == [older, newer]
    by_id = {project["id"]: project for project in listed}
    assert by_id[older]["last_activity_at"] > by_id[older]["updated_at"]
    # Without any work inside it, a project's last activity is its own update time.
    assert by_id[newer]["last_activity_at"] == by_id[newer]["updated_at"]


async def test_last_activity_is_only_on_the_list(env) -> None:
    client, _maker = env
    response = await client.post("/api/v1/projects", json={"name": "Solo", "aspect_ratio": "16:9", "fps": 24})
    assert response.status_code == 201, response.text
    assert "last_activity_at" not in response.json()
    listed = (await client.get("/api/v1/projects")).json()
    assert listed[0]["id"] == response.json()["id"] and "last_activity_at" in listed[0]
