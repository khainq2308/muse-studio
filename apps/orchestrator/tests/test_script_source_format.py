"""Script import ``source_format``: an enum of the formats the parser really handles.

The backend runs one parser (MuseFlow, which also accepts Markdown heading/bold markers) for
every import, so the write contract only accepts ``museflow``. Revisions stored before the enum
existed may carry other strings (the old ORM default was ``markdown``); reads keep returning them.
"""

from __future__ import annotations

import os
import tempfile
import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_source_format_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base, ScriptRevision  # noqa: E402

SCRIPT = """
# SCENE 1: Harbor
**SHOT 1** Sailor waves
- Character: Sailor
- Action: Waves at the boat
- Duration: 4
"""


@pytest.fixture()
async def harness():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac, session_factory
    app.dependency_overrides.clear()
    await engine.dispose()


async def _project(client: AsyncClient) -> str:
    response = await client.post("/api/v1/projects", json={"name": "Source format"})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def test_museflow_is_accepted_and_is_the_default(harness) -> None:
    client, _ = harness
    project_id = await _project(client)

    explicit = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": SCRIPT, "source_format": "museflow"},
    )
    assert explicit.status_code == 201, explicit.text
    implicit = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import", json={"raw_content": SCRIPT}
    )
    assert implicit.status_code == 201, implicit.text

    revisions = (await client.get(f"/api/v1/projects/{project_id}/script-revisions")).json()
    assert {rev["source_format"] for rev in revisions} == {"museflow"}


@pytest.mark.parametrize("value", ["markdown", "plaintext", "MuseFlow", "fountain", ""])
async def test_unknown_or_legacy_formats_are_rejected_on_write(harness, value: str) -> None:
    client, _ = harness
    project_id = await _project(client)

    response = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": SCRIPT, "source_format": value},
    )
    assert response.status_code == 422, response.text
    revisions = (await client.get(f"/api/v1/projects/{project_id}/script-revisions")).json()
    assert revisions == []


async def test_legacy_stored_values_are_still_readable(harness) -> None:
    client, session_factory = harness
    project_id = await _project(client)
    async with session_factory() as session:
        for number, legacy in enumerate(("markdown", "plaintext"), start=1):
            session.add(
                ScriptRevision(
                    id=f"scr_{uuid.uuid4().hex[:10]}",
                    project_id=project_id,
                    version_number=number,
                    source_format=legacy,
                    raw_content=SCRIPT,
                )
            )
        await session.commit()

    response = await client.get(f"/api/v1/projects/{project_id}/script-revisions")
    assert response.status_code == 200, response.text
    assert sorted(rev["source_format"] for rev in response.json()) == ["markdown", "plaintext"]


def test_openapi_declares_the_write_enum() -> None:
    schema = app.openapi()["components"]["schemas"]
    write = schema["ScriptImportIn"]["properties"]["source_format"]
    resolved = schema[write["$ref"].rsplit("/", 1)[-1]] if "$ref" in write else write
    assert resolved.get("enum") == ["museflow"]
    # Reads stay a plain string: legacy rows may hold other values.
    assert schema["ScriptRevisionOut"]["properties"]["source_format"]["type"] == "string"


def test_orm_default_is_a_supported_format() -> None:
    column = ScriptRevision.__table__.columns["source_format"]
    assert column.default is not None and column.default.arg == "museflow"


def test_api_enum_matches_the_parser_formats() -> None:
    from muse_orchestrator.api.pipeline import ScriptImportIn
    from muse_orchestrator.services.script_parser import (
        DEFAULT_SCRIPT_SOURCE_FORMAT,
        SCRIPT_SOURCE_FORMATS,
    )

    annotation = ScriptImportIn.model_fields["source_format"].annotation
    assert tuple(item.value for item in annotation) == SCRIPT_SOURCE_FORMATS
    assert DEFAULT_SCRIPT_SOURCE_FORMAT in SCRIPT_SOURCE_FORMATS
