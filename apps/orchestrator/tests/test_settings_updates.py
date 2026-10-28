"""PATCH project settings and PATCH connection settings."""
from __future__ import annotations

import os
import tempfile

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_settings_test_"))

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.core.security import vault  # noqa: E402
from muse_orchestrator.models.domain import AuditEvent, Base, ProviderConnection  # noqa: E402
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter  # noqa: E402

SECRET = "sk-settings-secret-123456"


@pytest.fixture()
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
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


async def _project(client: AsyncClient) -> str:
    response = await client.post("/api/v1/projects", json={"name": "Film", "aspect_ratio": "16:9", "fps": 24})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _connection(client: AsyncClient, name: str = "gw") -> dict:
    response = await client.post("/api/v1/connections", json={
        "name": name, "provider_type": "muse2api", "base_url": "http://127.0.0.1:9", "api_key": SECRET,
    })
    assert response.status_code == 201, response.text
    return response.json()


async def test_project_settings_change_only_given_fields_and_are_audited(env) -> None:
    client, maker = env
    pid = await _project(client)
    response = await client.patch(f"/api/v1/projects/{pid}", json={"aspect_ratio": "9:16", "fps": 30, "name": "  New  "})
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["aspect_ratio"], body["fps"], body["name"]) == ("9:16", 30, "New")
    assert body["style_preset"] == "2d_anime_cinematic"
    listed = {p["id"]: p for p in (await client.get("/api/v1/projects")).json()}
    assert listed[pid]["aspect_ratio"] == "9:16"
    async with maker() as session:
        events = (await session.execute(select(AuditEvent).where(AuditEvent.action == "project.update"))).scalars().all()
    assert len(events) == 1
    assert events[0].details_redacted["changed"]["fps"] == {"from": 24, "to": 30}

    # Nothing changed: no new audit event.
    assert (await client.patch(f"/api/v1/projects/{pid}", json={"fps": 30})).status_code == 200
    async with maker() as session:
        count = len((await session.execute(select(AuditEvent).where(AuditEvent.action == "project.update"))).scalars().all())
    assert count == 1


@pytest.mark.parametrize("payload", [
    {"aspect_ratio": "4:3"},
    {"fps": 240},
    {"name": "   "},
    {"provider": "x"},
    {"style_preset": "s" * 129},
])
async def test_project_settings_reject_invalid_values(env, payload) -> None:
    client, _maker = env
    pid = await _project(client)
    assert (await client.patch(f"/api/v1/projects/{pid}", json=payload)).status_code == 422


async def test_project_settings_unknown_project_and_auth(env, monkeypatch) -> None:
    client, _maker = env
    assert (await client.patch("/api/v1/projects/proj_missing", json={"fps": 30})).status_code == 404
    monkeypatch.setattr(settings, "studio_admin_token", "settings-admin-token-1234567890")
    pid = "proj_any"
    assert (await client.patch(f"/api/v1/projects/{pid}", json={"fps": 30})).status_code == 401


async def _stored_key(maker, cid: str) -> str | None:
    async with maker() as session:
        connection = await session.get(ProviderConnection, cid)
        return vault.decrypt(connection.encrypted_api_key)


async def test_connection_settings_update_keep_the_key_and_reset_health_on_a_new_url(env) -> None:
    client, maker = env
    created = await _connection(client)
    cid = created["id"]
    response = await client.patch(f"/api/v1/connections/{cid}", json={"max_concurrency": 1, "api_key": ""})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["max_concurrency"] == 1
    # An empty key keeps the stored one.
    assert await _stored_key(maker, cid) == SECRET
    assert SECRET not in response.text

    moved = (await client.patch(f"/api/v1/connections/{cid}", json={
        "base_url": "http://127.0.0.1:10", "api_key": "sk-new-key-abcdef123456", "enabled": False,
    })).json()
    assert moved["base_url"] == "http://127.0.0.1:10" and moved["enabled"] is False
    assert moved["health_state"] == "unknown"
    assert await _stored_key(maker, cid) == "sk-new-key-abcdef123456"


async def test_connection_settings_reject_duplicates_and_bad_values(env) -> None:
    client, _maker = env
    first = await _connection(client, "alpha")
    await _connection(client, "beta")
    cid = first["id"]
    assert (await client.patch(f"/api/v1/connections/{cid}", json={"name": "BETA"})).status_code == 409
    assert (await client.patch(f"/api/v1/connections/{cid}", json={"max_concurrency": 0})).status_code == 422
    assert (await client.patch(f"/api/v1/connections/{cid}", json={"provider_type": "mock"})).status_code == 422
    assert (await client.patch(f"/api/v1/connections/{cid}", json={"base_url": "file:///etc/passwd"})).status_code in (400, 422)
    assert (await client.patch("/api/v1/connections/conn_missing", json={"enabled": False})).status_code == 404


async def test_gateway_account_count_reads_readyz(monkeypatch) -> None:
    adapter = Muse2ApiAdapter(base_url="http://127.0.0.1:9", api_key=SECRET)

    async def readyz(*_args, **_kwargs):
        return {"ready": True, "accounts": {"total": 2, "available": 1}}

    monkeypatch.setattr(adapter, "_request_json", readyz)
    assert await adapter.gateway_account_count() == 2

    async def no_accounts(*_args, **_kwargs):
        return {"ready": True, "accounts": {"total": True}}

    monkeypatch.setattr(adapter, "_request_json", no_accounts)
    assert await adapter.gateway_account_count() is None
