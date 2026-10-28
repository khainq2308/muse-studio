"""verify_single_admin 401/503 paths and workflow run-mode request validation."""
from __future__ import annotations

import os
import tempfile

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_auth_validation_test_"))

from muse_orchestrator.core import security  # noqa: E402
from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.core.security import verify_single_admin  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base  # noqa: E402
from tests.workflow_support import confirmed_run  # noqa: E402

TOKEN = "unit-test-admin-token-0123456789"


# --- verify_single_admin ------------------------------------------------------------------------


@pytest.mark.parametrize("supplied", [None, "", "wrong-token", TOKEN + "x", TOKEN[:-1], TOKEN.upper(), " " + TOKEN])
async def test_configured_token_rejects_missing_empty_and_wrong_values(
    monkeypatch: pytest.MonkeyPatch, supplied: str | None
) -> None:
    monkeypatch.setattr(settings, "studio_admin_token", TOKEN)
    with pytest.raises(HTTPException) as excinfo:
        await verify_single_admin(supplied)
    assert excinfo.value.status_code == 401
    assert excinfo.value.detail == "Invalid X-Studio-Admin-Token."
    # The expected token must never be echoed back.
    assert TOKEN not in str(excinfo.value.detail)


async def test_configured_token_accepts_the_exact_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "studio_admin_token", TOKEN)
    assert await verify_single_admin(TOKEN) == "admin_operator"


async def test_non_ascii_token_is_a_401_not_a_server_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "studio_admin_token", TOKEN)
    with pytest.raises(HTTPException) as excinfo:
        await verify_single_admin("tökén-ñ-✓")
    assert excinfo.value.status_code == 401


async def test_token_comparison_is_constant_time(monkeypatch: pytest.MonkeyPatch) -> None:
    """The comparison goes through hmac.compare_digest on bytes (never ==)."""
    calls: list[tuple[bytes, bytes]] = []
    real = security.hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(settings, "studio_admin_token", TOKEN)
    monkeypatch.setattr(security.hmac, "compare_digest", spy)
    assert await verify_single_admin(TOKEN) == "admin_operator"
    with pytest.raises(HTTPException):
        await verify_single_admin("nope")
    assert calls == [(TOKEN.encode(), TOKEN.encode()), (b"nope", TOKEN.encode())]
    assert all(isinstance(a, bytes) and isinstance(b, bytes) for a, b in calls)


async def test_missing_token_never_reaches_the_comparison(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(a: bytes, b: bytes) -> bool:  # pragma: no cover - must not run
        raise AssertionError("compare_digest called without a supplied token")

    monkeypatch.setattr(settings, "studio_admin_token", TOKEN)
    monkeypatch.setattr(security.hmac, "compare_digest", boom)
    with pytest.raises(HTTPException) as excinfo:
        await verify_single_admin(None)
    assert excinfo.value.status_code == 401


@pytest.mark.parametrize("environment", ["production", "staging", "prod", ""])
@pytest.mark.parametrize("unset", [None, ""])
async def test_unset_admin_token_outside_development_is_503(
    monkeypatch: pytest.MonkeyPatch, environment: str, unset: str | None
) -> None:
    monkeypatch.setattr(settings, "environment", environment)
    monkeypatch.setattr(settings, "studio_admin_token", unset)
    for supplied in (None, TOKEN):  # a supplied token cannot help when none is configured
        with pytest.raises(HTTPException) as excinfo:
            await verify_single_admin(supplied)
        assert excinfo.value.status_code == 503
        assert excinfo.value.detail == "Admin authentication is not configured."


@pytest.mark.parametrize("environment", ["development", "dev", "local", "test", "TESTING", " Development "])
async def test_unset_admin_token_in_development_is_allowed(
    monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    monkeypatch.setattr(settings, "environment", environment)
    monkeypatch.setattr(settings, "studio_admin_token", None)
    assert await verify_single_admin(None) == "admin_operator"


# --- workflow run request validation -----------------------------------------------------------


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
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


async def _runs_url(client: AsyncClient) -> tuple[str, list[str]]:
    pid = (await client.post("/api/v1/projects", json={"name": "Runs"})).json()["id"]
    workflow = (
        await client.post(
            f"/api/v1/projects/{pid}/workflows",
            json={
                "use_default_m3_template": False,
                "nodes": [
                    {"node_id": "a", "node_type": "PromptRefine", "config": {}},
                    {"node_id": "b", "node_type": "Note/Group", "config": {}},
                ],
                "edges": [],
            },
        )
    ).json()
    return f"/api/v1/projects/{pid}/workflows/{workflow['id']}/runs", ["a", "b"]


@pytest.mark.parametrize("run_mode", ["from_here", "downstream"])
@pytest.mark.parametrize("body_extra", [{}, {"start_node_id": None}, {"start_node_id": ""}])
async def test_partial_run_modes_require_start_node_id(
    client: AsyncClient, run_mode: str, body_extra: dict[str, object]
) -> None:
    runs, _ = await _runs_url(client)
    response = await client.post(runs, json={"run_mode": run_mode, **body_extra})
    assert response.status_code == 422, response.text
    assert "start_node_id is required" in response.text


@pytest.mark.parametrize("run_mode", ["from_here", "downstream"])
async def test_partial_run_with_unknown_start_node_is_a_400(client: AsyncClient, run_mode: str) -> None:
    runs, _ = await _runs_url(client)
    response = await client.post(runs, json={"run_mode": run_mode, "start_node_id": "missing"})
    assert response.status_code == 400, response.text
    assert "missing" in str(response.json()["detail"])


@pytest.mark.parametrize("run_mode", ["from_here", "downstream"])
async def test_partial_run_with_a_known_start_node_is_accepted(client: AsyncClient, run_mode: str) -> None:
    runs, nodes = await _runs_url(client)
    unconfirmed = await client.post(runs, json={"run_mode": run_mode, "start_node_id": nodes[0]})
    assert unconfirmed.status_code == 409, unconfirmed.text
    assert unconfirmed.json()["category"] == "quota_confirmation_required"
    response = await confirmed_run(client, runs, {"run_mode": run_mode, "start_node_id": nodes[0]})
    assert response.status_code == 201, response.text


async def test_unknown_run_mode_is_rejected_and_full_needs_no_start_node(client: AsyncClient) -> None:
    runs, _ = await _runs_url(client)
    assert (await client.post(runs, json={"run_mode": "sideways"})).status_code == 422
    assert (await confirmed_run(client, runs, {"run_mode": "full"})).status_code == 201
