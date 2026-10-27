"""``ConnectionOut.video_references_supported``: whether video tasks on a connection send references.

It mirrors the dispatch decision in ``GenerationQueueService.step_task`` (references are loaded
only when the provider has a video reference field) so the studio can warn before a shot that
depends on Story Bible references is rendered without them. Generation behaviour is unchanged.
"""

from __future__ import annotations

import os
import tempfile
from types import SimpleNamespace

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_reference_capability_test_"))

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base  # noqa: E402
from muse_orchestrator.providers.mock_provider import MockVideoProvider  # noqa: E402
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter  # noqa: E402
from muse_orchestrator.providers.base import ProviderHealth  # noqa: E402
from muse_orchestrator.services.account_pool import (  # noqa: E402
    build_provider_for_account,
    connection_supports_video_references,
)


@pytest.fixture()
async def client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac
    app.dependency_overrides.clear()
    await engine.dispose()


async def _create(client: AsyncClient, name: str, provider_type: str) -> dict:
    response = await client.post(
        "/api/v1/connections",
        json={
            "name": name,
            "provider_type": provider_type,
            "base_url": "http://127.0.0.1:9",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize(
    ("profile", "expected"),
    [("www222fff", False), ("compat", True), ("czg86389-hub", True)],
)
async def test_muse2api_connection_reports_the_active_payload_profile(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient, profile: str, expected: bool
) -> None:
    monkeypatch.setattr(settings, "video_payload_profile", profile)
    monkeypatch.setattr(settings, "video_payload_size", "16:9")
    created = await _create(client, f"gateway-{profile}", "muse2api")
    assert created["video_references_supported"] is expected

    listed = (await client.get("/api/v1/connections")).json()
    assert [item["video_references_supported"] for item in listed] == [expected]


async def test_mock_connection_always_sends_references(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient
) -> None:
    monkeypatch.setattr(settings, "video_payload_profile", "www222fff")
    monkeypatch.setattr(settings, "video_payload_size", "16:9")
    created = await _create(client, "mock-1", "mock")
    assert created["video_references_supported"] is True


@pytest.mark.parametrize("profile", ["www222fff", "compat", "czg86389-hub"])
@pytest.mark.parametrize("capability", [None, "supported", "unsupported", "unknown"])
def test_flag_matches_what_dispatch_reads_from_the_provider(
    monkeypatch: pytest.MonkeyPatch, profile: str, capability: str | None
) -> None:
    """The signal and the dispatch must never disagree (dispatch: getattr(provider, ..., True))."""
    monkeypatch.setattr(settings, "video_payload_profile", profile)
    snapshot = {} if capability is None else {"video_references": capability}
    connection = SimpleNamespace(
        provider_type="muse2api", base_url="http://127.0.0.1:9", timeout_seconds=30.0,
        encrypted_api_key=None, capabilities_snapshot=snapshot,
    )
    adapter = build_provider_for_account(connection, None)
    assert connection_supports_video_references(connection) is adapter.supports_video_references
    # Under www222fff only a gateway that advertised the capability gets references.
    expected = profile != "www222fff" or capability == "supported"
    assert adapter.supports_video_references is expected
    mock = SimpleNamespace(provider_type="mock", capabilities_snapshot={})
    assert connection_supports_video_references(mock) is getattr(
        MockVideoProvider(), "supports_video_references", True
    )


async def test_probe_records_the_gateway_video_reference_capability(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient
) -> None:
    monkeypatch.setattr(settings, "video_payload_profile", "www222fff")
    monkeypatch.setattr(settings, "video_payload_size", "16:9")
    created = await _create(client, "gw-probe", "muse2api")
    assert created["video_references_supported"] is False

    async def health(self):
        return ProviderHealth(healthy=True, ready=True, status_state="healthy", latency_ms=1.0)

    async def readyz(self, *_args, **_kwargs):
        return {"ready": True, "driver": {"capabilities": {"video_references": True}},
                "accounts": {"total": 1}}

    async def no_models(self):
        return []

    monkeypatch.setattr(Muse2ApiAdapter, "health", health)
    monkeypatch.setattr(Muse2ApiAdapter, "_request_json", readyz)
    monkeypatch.setattr(Muse2ApiAdapter, "list_models", no_models)
    probed = (await client.post(f"/api/v1/connections/{created['id']}/test")).json()
    assert probed["capabilities_snapshot"]["video_references"] == "supported"
    assert probed["capabilities_snapshot"]["gateway_accounts"] == 1
    assert probed["video_references_supported"] is True


def test_flag_is_typed_and_required_in_openapi() -> None:
    schema = app.openapi()["components"]["schemas"]["ConnectionOut"]
    assert schema["properties"]["video_references_supported"]["type"] == "boolean"
    assert "video_references_supported" in schema["required"]
