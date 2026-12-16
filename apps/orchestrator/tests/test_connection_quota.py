"""Usage of the muse.ai accounts behind a muse2api connection, read through the gateway's
``/admin`` routes (read-only, no generation spent)."""

from __future__ import annotations

import os
import tempfile

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_connection_quota_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base  # noqa: E402
from muse_orchestrator.providers.base import ErrorCategory, ProviderFailure  # noqa: E402
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter  # noqa: E402

BASE = "http://muse2api.test"
LISTING = {
    "data": [
        {"id": "acc_a", "label": "pthanh", "enabled": True, "status": "active",
         "cookies": {"hatch_sess": "abcd...wxyz"}, "meta": {"quota": {"plan": "Pro", "found": True,
                                                                      "weekly_used_pct": 10}}},
        {"id": "acc_b", "label": "spare", "enabled": False, "status": "active", "meta": {}},
        {"id": "acc_c", "label": "busy", "enabled": True, "status": "active",
         "meta": {"quota": {"plan": "Free", "weekly_used_pct": 80, "found": True}}},
    ]
}


def _gateway(seen: list[httpx.Request]) -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/admin/accounts":
            return httpx.Response(200, json=LISTING)
        if request.url.path == "/admin/accounts/acc_a/quota":
            return httpx.Response(200, json={"account_id": "acc_a", "quota": {
                "plan": "Pro", "weekly_used_pct": 37.5, "resets_at": "Mon 9:00", "extra_left": None,
                "found": True, "checked_at": 1765000000.0}})
        if request.url.path == "/admin/accounts/acc_c/quota":
            return httpx.Response(409, json={"error": {"message": "every tab is busy"}})
        return httpx.Response(404)
    return httpx.MockTransport(handle)


async def test_quotas_read_each_enabled_account_and_keep_the_last_snapshot_when_busy() -> None:
    seen: list[httpx.Request] = []
    adapter = Muse2ApiAdapter(BASE, "gw-key", transport=_gateway(seen))

    quotas = {item["account_id"]: item for item in await adapter.account_quotas()}

    assert quotas["acc_a"]["quota"]["weekly_used_pct"] == 37.5 and quotas["acc_a"]["error"] is None
    # A disabled account is not read live; its stored snapshot (none here) is kept.
    assert quotas["acc_b"]["quota"] is None and quotas["acc_b"]["enabled"] is False
    # A busy account keeps the gateway's last snapshot and says why the fresh read failed.
    assert quotas["acc_c"]["quota"]["weekly_used_pct"] == 80
    assert quotas["acc_c"]["error"] == "HTTP 409: every tab is busy"
    assert "cookies" not in quotas["acc_a"]
    assert seen[0].url.path == "/admin/accounts"
    assert sorted(r.url.path for r in seen[1:]) == ["/admin/accounts/acc_a/quota", "/admin/accounts/acc_c/quota"]
    assert all(r.method == "GET" and r.headers["Authorization"] == "Bearer gw-key" for r in seen)


async def test_accounts_are_read_side_by_side_and_odd_ids_are_skipped() -> None:
    import asyncio
    import time

    listing = {"data": [{"id": f"acc_{n}", "enabled": True, "meta": {}} for n in range(3)]
               + [{"id": "../quota", "enabled": True, "meta": {}}]}

    async def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/admin/accounts":
            return httpx.Response(200, json=listing)
        await asyncio.sleep(0.3)
        return httpx.Response(200, json={"quota": {"found": True, "weekly_used_pct": 5}})

    adapter = Muse2ApiAdapter(BASE, "gw-key", transport=httpx.MockTransport(handle))
    started = time.monotonic()
    quotas = await adapter.account_quotas()
    # Three reads of 0.3 s run together, not one after another (0.9 s).
    assert time.monotonic() - started < 0.75
    assert [q["account_id"] for q in quotas] == ["acc_0", "acc_1", "acc_2"]


async def test_refresh_asks_the_gateway_to_read_the_page_again() -> None:
    seen: list[httpx.Request] = []
    adapter = Muse2ApiAdapter(BASE, "gw-key", transport=_gateway(seen))
    await adapter.account_quotas(refresh=True)
    assert seen[1].url.params.get("refresh") == "1"


@pytest.fixture()
async def client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac
    app.dependency_overrides.clear()
    await engine.dispose()


async def _connection(client: AsyncClient, provider_type: str = "muse2api") -> str:
    created = await client.post("/api/v1/connections", json={
        "name": f"gw-{provider_type}", "provider_type": provider_type, "base_url": "http://127.0.0.1:9",
    })
    assert created.status_code == 201, created.text
    return created.json()["id"]


async def test_the_api_lists_only_quota_fields(monkeypatch: pytest.MonkeyPatch, client: AsyncClient) -> None:
    async def fake(self, *, refresh: bool = False):
        assert refresh is True
        return [{"account_id": "acc_a", "label": "pthanh", "enabled": True, "status": "active",
                 "quota": {"plan": "Pro", "weekly_used_pct": 37.5, "resets_at": "Mon 9:00",
                           "extra_left": "còn 875 triệu token", "found": True, "checked_at": 1765000000,
                           "source": "browser"},
                 "error": None}]
    monkeypatch.setattr(Muse2ApiAdapter, "account_quotas", fake)
    cid = await _connection(client)

    response = await client.get(f"/api/v1/connections/{cid}/quota", params={"refresh": "true"})

    assert response.status_code == 200, response.text
    assert response.json() == [{
        "account_id": "acc_a", "label": "pthanh", "enabled": True, "status": "active", "plan": "Pro",
        "weekly_used_pct": 37.5, "resets_at": "Mon 9:00", "extra_left": "còn 875 triệu token", "found": True,
        "checked_at": 1765000000.0, "error": None,
    }]


async def test_a_gateway_with_its_own_admin_key_is_said_plainly(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient,
) -> None:
    async def refused(self, *, refresh: bool = False):
        raise ProviderFailure(ErrorCategory.AUTH_FAILED, "401", 401, False)
    monkeypatch.setattr(Muse2ApiAdapter, "account_quotas", refused)
    cid = await _connection(client)

    response = await client.get(f"/api/v1/connections/{cid}/quota")

    assert response.status_code == 502
    assert response.json()["category"] == "gateway_admin_auth"
    assert "MUSE2API_ADMIN_KEY" in response.text


async def test_only_muse2api_connections_have_account_usage(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient,
) -> None:
    monkeypatch.setenv("ALLOW_MOCK_PROVIDER", "true")
    from muse_orchestrator.core.config import settings
    monkeypatch.setattr(settings, "allow_mock_provider", True, raising=False)
    cid = await _connection(client, "mock")
    response = await client.get(f"/api/v1/connections/{cid}/quota")
    assert response.status_code == 400 and response.json()["category"] == "quota_unsupported"


async def test_a_disabled_connection_is_not_read(client: AsyncClient) -> None:
    cid = await _connection(client)
    await client.patch(f"/api/v1/connections/{cid}", json={"enabled": False})
    response = await client.get(f"/api/v1/connections/{cid}/quota")
    assert response.status_code == 409 and response.json()["category"] == "connection_disabled"


async def test_a_reading_without_usage_says_why(monkeypatch: pytest.MonkeyPatch, client: AsyncClient) -> None:
    async def fake(self, *, refresh: bool = False):
        return [{"account_id": "acc_a", "label": "pthanh", "enabled": True, "status": "active",
                 "quota": {"found": False, "error": "settings menu item not found"}, "error": None}]
    monkeypatch.setattr(Muse2ApiAdapter, "account_quotas", fake)
    cid = await _connection(client)
    body = (await client.get(f"/api/v1/connections/{cid}/quota")).json()
    assert body[0]["found"] is False
    assert body[0]["error"] == "muse.ai: settings menu item not found"
