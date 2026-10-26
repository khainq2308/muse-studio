"""Script normalization jobs: API, worker run with a fake chat model, busy retries, failures."""
from __future__ import annotations

import os
import tempfile
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_normalize_test_"))

from muse_orchestrator.application.script_normalization_service import (  # noqa: E402
    BUSY_RETRY_DELAYS_SECONDS,
    ScriptNormalizationService,
)
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.infrastructure.repositories import StudioRepository  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base  # noqa: E402
from muse_orchestrator.providers.base import ErrorCategory, ProviderFailure  # noqa: E402
from muse_orchestrator.services.script_v2 import V2_EXAMPLE  # noqa: E402

HEADER = V2_EXAMPLE.split("CẢNH 1", 1)[0].strip()
SCENES = "CẢNH 1" + V2_EXAMPLE.split("CẢNH 1", 1)[1]
SOURCE = "CẢNH 1: Đồng hồ\nĐồng hồ điểm chín giờ, Yuka hét ở cầu thang.\n"


class _Pool:
    def __init__(self) -> None:
        self.jobs: list[tuple[str, tuple, dict]] = []

    async def enqueue_job(self, function: str, *args: Any, **kwargs: Any) -> object:
        self.jobs.append((function, args, kwargs))
        return object()


class FakeChatProvider:
    def __init__(self, replies: list[Any]) -> None:
        self.replies = list(replies)
        self.models: list[str] = []

    async def chat_completion(self, messages: list[dict[str, str]], model: str) -> str:
        self.models.append(model)
        reply = self.replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply


@pytest.fixture()
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    pool = _Pool()
    app.state.arq_pool = pool
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, pool
    finally:
        app.dependency_overrides.clear()
        app.state.arq_pool = previous_pool
        await engine.dispose()


async def _setup(client: AsyncClient, provider_type: str = "muse2api") -> tuple[str, str]:
    pid = (await client.post("/api/v1/projects", json={"name": "n", "aspect_ratio": "16:9", "fps": 24})).json()["id"]
    response = await client.post("/api/v1/connections", json={
        "name": "gw", "provider_type": provider_type, "base_url": "http://127.0.0.1:9",
        "api_key": "sk-normalize-secret-123456",
    })
    assert response.status_code == 201, response.text
    return pid, response.json()["id"]


async def _run(maker, job_id: str, provider: FakeChatProvider, sleeps: list[float] | None = None) -> str:
    async def sleep(seconds: float) -> None:
        (sleeps if sleeps is not None else []).append(seconds)

    async with maker() as session:
        service = ScriptNormalizationService(
            StudioRepository(session), provider_factory=lambda conn: provider, sleep=sleep
        )
        return await service.run_job(job_id)


async def test_template_route_serves_the_documented_example(env) -> None:
    client, _maker, _pool = env
    pid, _cid = await _setup(client)
    body = (await client.get(f"/api/v1/projects/{pid}/scripts/v2-template")).json()
    assert body == {"version": 2, "content": V2_EXAMPLE}


async def test_normalization_job_runs_to_a_valid_draft(env) -> None:
    client, maker, pool = env
    pid, cid = await _setup(client)
    response = await client.post(
        f"/api/v1/projects/{pid}/scripts/normalize", json={"raw_content": SOURCE, "connection_id": cid}
    )
    assert response.status_code == 202, response.text
    job = response.json()
    assert (job["state"], job["model_id"], job["stale"]) == ("queued", "muse-chat", False)
    assert pool.jobs == [("normalize_script_job", (job["id"],), {"_job_id": f"script-normalize:{job['id']}"})]

    provider = FakeChatProvider([f"```\n{HEADER}\n```", SCENES])
    assert await _run(maker, job["id"], provider) == "succeeded"
    done = (await client.get(f"/api/v1/projects/{pid}/scripts/normalize/{job['id']}")).json()
    assert done["state"] == "succeeded" and done["valid"] is True
    assert (done["progress_done"], done["progress_total"], done["requests"]) == (2, 2, 2)
    assert done["result_content"].startswith("MUSEFLOW 2")
    assert done["issues"] == []
    assert provider.models == ["muse-chat", "muse-chat"]
    # Nothing is applied: the project still has no shots.
    assert (await client.get(f"/api/v1/projects/{pid}/shots")).json() == []


async def test_busy_gateway_is_retried_then_succeeds(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job = (await client.post(f"/api/v1/projects/{pid}/scripts/normalize",
                             json={"raw_content": SOURCE, "connection_id": cid, "model_id": "gpt-4o"})).json()
    busy = ProviderFailure(ErrorCategory.UPSTREAM_5XX, "no account available", 503, True)
    sleeps: list[float] = []
    provider = FakeChatProvider([busy, busy, HEADER, SCENES])
    assert await _run(maker, job["id"], provider, sleeps) == "succeeded"
    assert sleeps == list(BUSY_RETRY_DELAYS_SECONDS[:2])
    assert provider.models[0] == "gpt-4o"


async def test_non_retryable_chat_failure_fails_the_job_with_a_redacted_message(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    job = (await client.post(f"/api/v1/projects/{pid}/scripts/normalize",
                             json={"raw_content": SOURCE, "connection_id": cid})).json()
    failure = ProviderFailure(ErrorCategory.AUTH_FAILED, "bad key sk-normalize-secret-123456", 401, False)
    assert await _run(maker, job["id"], FakeChatProvider([failure])) == "failed"
    done = (await client.get(f"/api/v1/projects/{pid}/scripts/normalize/{job['id']}")).json()
    assert done["state"] == "failed"
    assert "auth_failed" in done["error_message"]
    assert "sk-normalize-secret-123456" not in done["error_message"]
    # A finished job is not run again.
    assert await _run(maker, job["id"], FakeChatProvider([])) == "failed"


async def test_mock_connection_and_unknown_job_are_refused(env) -> None:
    client, _maker, pool = env
    pid, cid = await _setup(client, provider_type="mock")
    response = await client.post(f"/api/v1/projects/{pid}/scripts/normalize",
                                 json={"raw_content": SOURCE, "connection_id": cid})
    assert response.status_code == 422
    assert response.json()["category"] == "normalizer_connection_unsupported"
    assert pool.jobs == []
    assert (await client.get(f"/api/v1/projects/{pid}/scripts/normalize/nrm_nope")).status_code == 404


async def test_adapter_chat_completion_contract() -> None:
    import json

    import httpx

    from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter

    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append({"path": request.url.path, "auth": request.headers.get("authorization"), "body": body})
        if body["messages"][0]["content"] == "busy":
            return httpx.Response(503, json={"error": {"message": "no account available"}})
        if body["messages"][0]["content"] == "empty":
            return httpx.Response(200, json={"choices": [{"message": {"content": "  "}}]})
        return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "MUSEFLOW 2"}}]})

    adapter = Muse2ApiAdapter("http://gw.local", api_key="sk-x", transport=httpx.MockTransport(handler))
    assert await adapter.chat_completion([{"role": "user", "content": "hi"}], "muse-chat") == "MUSEFLOW 2"
    assert seen[0] == {
        "path": "/v1/chat/completions",
        "auth": "Bearer sk-x",
        "body": {"model": "muse-chat", "messages": [{"role": "user", "content": "hi"}], "stream": False},
    }
    with pytest.raises(ProviderFailure) as busy:
        await adapter.chat_completion([{"role": "user", "content": "busy"}], "muse-chat")
    assert busy.value.retryable is True
    with pytest.raises(ProviderFailure) as empty:
        await adapter.chat_completion([{"role": "user", "content": "empty"}], "muse-chat")
    assert empty.value.retryable is False
