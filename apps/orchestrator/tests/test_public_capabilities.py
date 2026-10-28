"""Public capability signal on /healthz and timezone-aware UTC timestamps in API responses."""
from __future__ import annotations

import os
import tempfile
from datetime import UTC, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_public_capabilities_test_"))

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.core.security import admin_token_required, verify_single_admin  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base, UTCDateTime  # noqa: E402

TOKEN = "unit-test-admin-token-0123456789"

DEV_ENVIRONMENTS = ["development", "dev", "local", "test", "TESTING", " Development "]
NON_DEV_ENVIRONMENTS = ["production", "staging", "prod", ""]

# (environment, configured token, expected admin_token_required)
MATRIX = (
    [(env, None, False) for env in DEV_ENVIRONMENTS]
    + [(env, "", False) for env in DEV_ENVIRONMENTS]
    + [(env, TOKEN, True) for env in DEV_ENVIRONMENTS]
    + [(env, None, True) for env in NON_DEV_ENVIRONMENTS]
    + [(env, "", True) for env in NON_DEV_ENVIRONMENTS]
    + [(env, TOKEN, True) for env in NON_DEV_ENVIRONMENTS]
)


@pytest.fixture()
async def public_client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac


@pytest.mark.parametrize(("environment", "token", "expected"), MATRIX)
async def test_healthz_reports_whether_an_admin_token_is_required(
    monkeypatch: pytest.MonkeyPatch,
    public_client: AsyncClient,
    environment: str,
    token: str | None,
    expected: bool,
) -> None:
    monkeypatch.setattr(settings, "environment", environment)
    monkeypatch.setattr(settings, "studio_admin_token", token)
    # Public: no admin header is sent, even when a token is configured.
    response = await public_client.get("/healthz")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["admin_token_required"] is expected
    assert TOKEN not in response.text


@pytest.mark.parametrize(("environment", "token", "expected"), MATRIX)
async def test_signal_mirrors_verify_single_admin(
    monkeypatch: pytest.MonkeyPatch, environment: str, token: str | None, expected: bool
) -> None:
    """Not required <=> verify_single_admin lets a request without a token through."""
    monkeypatch.setattr(settings, "environment", environment)
    monkeypatch.setattr(settings, "studio_admin_token", token)
    assert admin_token_required() is expected
    try:
        await verify_single_admin(None)
        tokenless_allowed = True
    except HTTPException:
        tokenless_allowed = False
    assert tokenless_allowed is (not expected)


def test_healthz_is_typed_in_openapi() -> None:
    schema = app.openapi()
    content = schema["paths"]["/healthz"]["get"]["responses"]["200"]["content"]
    ref = content["application/json"]["schema"]["$ref"]
    model = schema["components"]["schemas"][ref.rsplit("/", 1)[-1]]
    assert model["properties"]["admin_token_required"]["type"] == "boolean"
    assert "admin_token_required" in model["required"]


# --- timezone-aware UTC timestamps --------------------------------------------------------------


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
        await engine.dispose()


def _parse_aware(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    assert parsed.tzinfo is not None, f"timestamp without a timezone designator: {value!r}"
    assert parsed.utcoffset() == timedelta(0), f"timestamp is not UTC: {value!r}"
    return parsed


async def test_project_timestamps_read_back_from_sqlite_are_utc_aware(client: AsyncClient) -> None:
    before = datetime.now(UTC)
    created = (await client.post("/api/v1/projects", json={"name": "Timezones"})).json()
    after = datetime.now(UTC)

    listed = next(p for p in (await client.get("/api/v1/projects")).json() if p["id"] == created["id"])
    for payload in (created, listed):
        for field in ("created_at", "updated_at"):
            stamp = _parse_aware(payload[field])
            # The value is the real UTC instant, not local wall-clock time.
            assert before - timedelta(seconds=1) <= stamp <= after + timedelta(seconds=1)


def test_utc_datetime_type_normalises_binds_and_results() -> None:
    column_type = UTCDateTime()
    ict = timezone(timedelta(hours=7))
    # A non-UTC aware value is stored as the same instant in UTC.
    bound = column_type.process_bind_param(datetime(2026, 10, 26, 18, 0, tzinfo=ict), None)
    assert bound == datetime(2026, 10, 26, 11, 0, tzinfo=UTC)
    # A naive value is treated as UTC (the backend only ever writes UTC).
    assert column_type.process_bind_param(datetime(2026, 10, 26, 11, 0), None) == datetime(
        2026, 10, 26, 11, 0, tzinfo=UTC
    )
    # SQLite returns naive values; they come back as UTC-aware.
    result = column_type.process_result_value(datetime(2026, 10, 26, 11, 0), None)
    assert result == datetime(2026, 10, 26, 11, 0, tzinfo=UTC)
    assert result is not None and result.tzinfo is not None
    assert column_type.process_bind_param(None, None) is None
    assert column_type.process_result_value(None, None) is None
