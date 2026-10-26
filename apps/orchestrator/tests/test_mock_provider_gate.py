"""The fabricating ``mock`` provider is gated by environment / ALLOW_MOCK_PROVIDER, and a
real provider never silently receives a mock model name."""
from __future__ import annotations

import os
import tempfile

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_mock_gate_test_"))

from muse_orchestrator.core.config import MOCK_PROVIDER_DISABLED_CATEGORY, Settings, settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Base,
    GenerationTaskRecord,
    ProviderConnection,
    QueueTaskState,
)
from muse_orchestrator.providers.base import ProviderFailure  # noqa: E402
from muse_orchestrator.services.account_pool import build_provider_for_account  # noqa: E402

ADMIN_TOKEN = "gate-test-admin-token-0123456789abcdef"
ADMIN = {"X-Studio-Admin-Token": ADMIN_TOKEN}
SCRIPT = "SCENE 1: Roof\nSHOT 1: Hero looks out\n- Action: Wind\n"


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


def _production(monkeypatch: pytest.MonkeyPatch, *, allow_mock: bool = False) -> None:
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "studio_admin_token", ADMIN_TOKEN)
    monkeypatch.setattr(settings, "allow_mock_provider", allow_mock)


async def _project_with_shot(client: AsyncClient, headers: dict[str, str] | None = None) -> tuple[str, str]:
    pid = (await client.post("/api/v1/projects", json={"name": "Gate"}, headers=headers)).json()["id"]
    await client.post(
        f"/api/v1/projects/{pid}/scripts/import",
        json={"raw_content": SCRIPT, "auto_apply_proposal": True},
        headers=headers,
    )
    shots = (await client.get(f"/api/v1/projects/{pid}/shots", headers=headers)).json()
    return pid, shots[0]["id"]


async def _connection(
    client: AsyncClient, provider_type: str, name: str = "c", headers: dict[str, str] | None = None
) -> str:
    response = await client.post(
        "/api/v1/connections",
        json={"name": name, "provider_type": provider_type, "base_url": "https://provider.example.com"},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_settings_gate_matrix(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MUSE2API_VIDEO_PAYLOAD_PROFILE", "czg86389-hub")
    assert Settings(environment="development").mock_provider_allowed is True
    assert Settings(environment="test").mock_provider_allowed is True
    prod = dict(
        environment="production",
        studio_admin_token="configured-token-0123456789abcdefghij",
        secret_encryption_key="replace-this-with-a-stable-production-secret-32",
    )
    assert Settings(**prod).mock_provider_allowed is False
    assert Settings(**prod, allow_mock_provider=True).mock_provider_allowed is True


async def test_development_allows_mock_connection_create(client: AsyncClient) -> None:
    assert await _connection(client, "mock")


async def test_production_rejects_mock_connection_create(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _production(monkeypatch)
    response = await client.post(
        "/api/v1/connections",
        json={"name": "m", "provider_type": "mock", "base_url": "https://provider.example.com"},
        headers=ADMIN,
    )
    assert response.status_code == 403
    body = response.json()
    assert body["category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert body["retryable"] is False
    assert "ALLOW_MOCK_PROVIDER" in str(body["detail"])
    # A real provider is unaffected.
    assert await _connection(client, "muse2api", "real", ADMIN)
    listed = (await client.get("/api/v1/connections", headers=ADMIN)).json()
    assert [c["provider_type"] for c in listed] == ["muse2api"]


async def test_production_with_explicit_opt_in_allows_mock(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _production(monkeypatch, allow_mock=True)
    assert await _connection(client, "mock", "m", ADMIN)


async def test_production_rejects_testing_an_existing_mock_connection(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    conn_id = await _connection(client, "mock")
    _production(monkeypatch)
    response = await client.post(f"/api/v1/connections/{conn_id}/test", headers=ADMIN)
    assert response.status_code == 403
    assert response.json()["category"] == MOCK_PROVIDER_DISABLED_CATEGORY


async def test_production_refuses_to_enqueue_on_an_existing_mock_connection(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    _production(monkeypatch)
    response = await client.post(
        "/api/v1/queue/tasks",
        json={"shot_id": shot_id, "connection_id": conn_id, "model_id": "muse-video-mock-v1"},
        headers=ADMIN,
    )
    assert response.status_code == 422
    body = response.json()
    assert "ALLOW_MOCK_PROVIDER" in str(body["detail"])
    assert body["category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert body["retryable"] is False


async def test_production_batch_launch_rejects_mock_connection(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid, _ = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    _production(monkeypatch)
    response = await client.post(
        f"/api/v1/projects/{pid}/batch/launch", json={"connection_id": conn_id}, headers=ADMIN
    )
    assert response.status_code == 422
    body = response.json()
    assert "ALLOW_MOCK_PROVIDER" in str(body["detail"])
    assert body["category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert body["retryable"] is False


async def _failed_shot_with_mock_task(client: AsyncClient) -> tuple[str, str, str]:
    pid, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    task_id = (
        await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    ).json()["id"]
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import ShotGenerationState, ShotRecord

        (await db.get(GenerationTaskRecord, task_id)).state = QueueTaskState.FAILED
        (await db.get(ShotRecord, shot_id)).generation_state = ShotGenerationState.FAILED
        await db.commit()
    return pid, conn_id, task_id


@pytest.mark.parametrize("explicit_connection", [True, False])
async def test_production_retry_failed_rejects_mock_connection_with_the_shared_shape(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, explicit_connection: bool
) -> None:
    pid, conn_id, _ = await _failed_shot_with_mock_task(client)
    _production(monkeypatch)
    response = await client.post(
        f"/api/v1/projects/{pid}/batch/retry-failed",
        params={"connection_id": conn_id} if explicit_connection else {},
        headers=ADMIN,
    )
    assert response.status_code == 422
    body = response.json()
    assert body["category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert body["retryable"] is False
    assert "ALLOW_MOCK_PROVIDER" in str(body["detail"])


async def test_production_flag_continuity_regenerate_rejects_mock_connection_with_the_shared_shape(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid, conn_id, task_id = await _failed_shot_with_mock_task(client)
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import Asset, ShotTakeRecord

        task = await db.get(GenerationTaskRecord, task_id)
        db.add(Asset(
            id="asset_gate1", project_id=task.project_id, asset_type="video", filename="v.mp4",
            storage_rel_path="x/gate.mp4", mime_type="video/mp4", size_bytes=1, sha256="0" * 64,
        ))
        await db.flush()
        db.add(ShotTakeRecord(id="take_gate1", project_id=task.project_id, shot_id=task.shot_id,
                              take_number=1, task_id=task_id, asset_id="asset_gate1",
                              model_id=task.model_id, prompt_hash=task.prompt_hash))
        await db.commit()
        shot_id = task.shot_id
    _production(monkeypatch)
    response = await client.post(
        f"/api/v1/projects/{pid}/shots/{shot_id}/takes/take_gate1/flag-continuity",
        json={"continuity_flagged": True, "regenerate_now": True, "connection_id": conn_id},
        headers=ADMIN,
    )
    assert response.status_code == 422, response.text
    assert response.json()["category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert response.json()["retryable"] is False


@pytest.mark.parametrize("steps_before_switch", [0, 1])
async def test_production_fails_dispatch_and_polling_of_a_mock_task_closed(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, steps_before_switch: int
) -> None:
    """A task enqueued (or already dispatched) while the mock was allowed must not proceed."""
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    task_id = (
        await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    ).json()["id"]
    for _ in range(steps_before_switch):
        stepped = (await client.post(f"/api/v1/queue/tasks/{task_id}/step")).json()
        assert stepped["external_task_id"].startswith("mock_vid_")

    _production(monkeypatch)
    result = await client.post(f"/api/v1/queue/tasks/{task_id}/step", headers=ADMIN)
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["state"] == "failed"
    assert body["error_category"] == MOCK_PROVIDER_DISABLED_CATEGORY
    assert body["retryable"] is False
    assert body["result_asset_id"] is None
    async with client.maker() as db:  # type: ignore[attr-defined]
        row = await db.get(GenerationTaskRecord, task_id)
        assert row is not None and row.state == QueueTaskState.FAILED


async def test_production_opt_in_lets_a_mock_task_run(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    task_id = (
        await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    ).json()["id"]
    _production(monkeypatch, allow_mock=True)
    body = (await client.post(f"/api/v1/queue/tasks/{task_id}/step", headers=ADMIN)).json()
    assert body["state"] == "running"


def test_provider_factory_refuses_mock_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    connection = ProviderConnection(
        id="conn_x", name="x", provider_type="mock", base_url="https://provider.example.com",
        api_key_masked="[NOT_SET]", timeout_seconds=30.0, max_concurrency=1, enabled=True,
    )
    assert build_provider_for_account(connection, None) is not None  # development
    monkeypatch.setattr(settings, "environment", "production")
    with pytest.raises(ProviderFailure) as excinfo:
        build_provider_for_account(connection, None)
    assert excinfo.value.retryable is False
    monkeypatch.setattr(settings, "allow_mock_provider", True)
    assert build_provider_for_account(connection, None) is not None


# --- model_id: no mock default for real providers -----------------------------------------


async def test_omitted_model_id_uses_the_mock_default_only_for_mock_connections(client: AsyncClient) -> None:
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    created = await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    assert created.status_code == 201
    assert created.json()["model_id"] == "muse-video-mock-v1"


async def test_omitted_model_id_is_rejected_for_a_real_provider(client: AsyncClient) -> None:
    pid, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "muse2api")
    response = await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    assert response.status_code == 422
    assert "model_id is required" in str(response.json()["detail"])
    assert "mock" not in str(response.json()["detail"]).lower()

    batch = await client.post(f"/api/v1/projects/{pid}/batch/launch", json={"connection_id": conn_id})
    assert batch.status_code == 422
    assert "model_id is required" in str(batch.json()["detail"])

    async with client.maker() as db:  # type: ignore[attr-defined]
        from sqlalchemy import func, select

        count = (await db.execute(select(func.count()).select_from(GenerationTaskRecord))).scalar_one()
        assert count == 0


async def test_explicit_model_id_is_used_verbatim_for_a_real_provider(client: AsyncClient) -> None:
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "muse2api")
    response = await client.post(
        "/api/v1/queue/tasks",
        json={"shot_id": shot_id, "connection_id": conn_id, "model_id": "veo-3"},
    )
    assert response.status_code == 201
    assert response.json()["model_id"] == "veo-3"


async def test_retry_failed_without_history_requires_a_model_for_a_real_provider(client: AsyncClient) -> None:
    pid, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "muse2api")
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import ShotGenerationState, ShotRecord

        shot = await db.get(ShotRecord, shot_id)
        shot.generation_state = ShotGenerationState.FAILED
        await db.commit()
    response = await client.post(
        f"/api/v1/projects/{pid}/batch/retry-failed", params={"connection_id": conn_id}
    )
    assert response.status_code == 422
    assert "model_id is required" in str(response.json()["detail"])


def test_openapi_model_id_is_optional_not_a_mock_default() -> None:
    schemas = app.openapi()["components"]["schemas"]
    for name in ("EnqueueTaskIn", "BatchLaunchIn", "ContinuityFlagIn"):
        schema = schemas[name]
        assert "model_id" not in schema.get("required", [])
        assert "muse-video-mock-v1" not in str(schema["properties"]["model_id"])


def _legacy_idempotency_key(shot_id: str, task_type: str, model_id: str, conn_id: str, prompt_hash: str) -> str:
    import hashlib

    return hashlib.sha256(
        f"{shot_id}:{task_type}:{model_id}:{conn_id}:{prompt_hash}:no_first_frame".encode("utf-8")
    ).hexdigest()[:32]


async def test_omitted_model_id_on_mock_keeps_the_pre_resolution_video_idempotency_key(
    client: AsyncClient,
) -> None:
    """Resolving model_id before key derivation must not change the key a mock client got
    when the schema still defaulted ``model_id`` to ``muse-video-mock-v1``."""
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    created = await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    assert created.status_code == 201
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import ShotRecord

        shot = await db.get(ShotRecord, shot_id)
        task = await db.get(GenerationTaskRecord, created.json()["id"])
        assert task.idempotency_key == _legacy_idempotency_key(
            shot_id, "video", "muse-video-mock-v1", conn_id, shot.prompt_hash
        )
    # Replaying the same omitted-model request is still the same request.
    again = await client.post("/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id})
    assert again.json()["id"] == created.json()["id"]


async def test_omitted_model_id_on_a_mock_image_task_uses_the_image_default_in_the_key(
    client: AsyncClient,
) -> None:
    """Known, mock-only change: an image task that omitted model_id used to be keyed (and
    stored) with the video mock model; it now gets the image mock model."""
    _, shot_id = await _project_with_shot(client)
    conn_id = await _connection(client, "mock")
    created = await client.post(
        "/api/v1/queue/tasks", json={"shot_id": shot_id, "connection_id": conn_id, "task_type": "image"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["model_id"] == "muse-image-mock-v1"
    async with client.maker() as db:  # type: ignore[attr-defined]
        from muse_orchestrator.models.domain import ShotRecord

        shot = await db.get(ShotRecord, shot_id)
        task = await db.get(GenerationTaskRecord, created.json()["id"])
        assert task.idempotency_key == _legacy_idempotency_key(
            shot_id, "image", "muse-image-mock-v1", conn_id, shot.prompt_hash
        )
